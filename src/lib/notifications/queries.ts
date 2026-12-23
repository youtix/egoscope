// The reads of the Telegram notifications (module map §2.5): the link's state for the settings
// screen and Home's banners (TEL-32, TEL-36, TEL-37), the message log (TEL-33, TEL-34), and the
// bot's username for the deep link and the installation check (TEL-29). Nothing here changes
// the link or a message.

import { and, desc, eq, gt, isNull } from 'drizzle-orm';

import { notificationMessages, telegramLinkCodes, telegramLinks } from '@/lib/db';
import { record } from '@/lib/journal';
import { withQuota } from '@/lib/quotas';
import { err, ok } from '@/lib/result';
import { now, toEpochMs } from '@/lib/time';

import type { NotificationMessageRow } from './types';
import type { Database } from '@/lib/db';
import type { Result } from '@/lib/result';
import type { CallContext, Telegram, TelegramError, TelegramOutcome } from '@/lib/telegram';
import type { EpochMs } from '@/lib/time';

/** The bot of this deployment and the context of the calls made to it (TEL-29). */
export type BotCall = Readonly<{ bot: Telegram; ctx: CallContext }>;

/**
 * Why a call to the bot gave no answer: deferred by the quota of Telegram until `availableAt`
 * (TRV-04), or failed as the port says (TEL-35, TEL-37).
 */
export type BotUnavailable =
  | Readonly<{ kind: 'deferred'; availableAt: EpochMs | null }>
  | Readonly<{ kind: 'failed'; error: TelegramError }>;

/**
 * The state of the link (TEL-32): not linked, awaiting confirmation until its code expires,
 * linked since an instant, with the expiry of the code that would replace the chat while one
 * is pending (TEL-30), or broken since an instant (TEL-37); always with the last successful
 * send.
 */
export type LinkStatus = Readonly<{ lastSuccessfulSendAt: EpochMs | null }> &
  (
    | Readonly<{ status: 'not_linked' }>
    | Readonly<{ status: 'awaiting_confirmation'; codeExpiresAt: EpochMs }>
    | Readonly<{ status: 'linked'; since: EpochMs; codeExpiresAt: EpochMs | null }>
    | Readonly<{ status: 'broken'; since: EpochMs }>
  );

type MessageStatus = NotificationMessageRow['status'];

/** Which messages the log lists: those of one status, or all of them. */
export type MessageFilter = Readonly<{ status?: MessageStatus }>;

/** One message of the log (TEL-33, TEL-34): what it is, its status and dates, why it failed. */
export type MessageView = Readonly<{
  id: number;
  kind: NotificationMessageRow['kind'];
  status: MessageStatus;
  createdAt: EpochMs;
  scheduledSendAt: EpochMs | null;
  sentAt: EpochMs | null;
  lastFailureAt: EpochMs | null;
  lastFailureReason: string | null;
  discardReason: NotificationMessageRow['discardReason'];
}>;

const epoch = (date: Date): EpochMs => toEpochMs(date.getTime());
const epochOrNull = (date: Date | null): EpochMs | null => (date === null ? null : epoch(date));

/**
 * What a call to the bot records beside the call itself. `journaled`: a failed call is journaled
 * (TRV-41). `counted_only`: the quota guard counts the call, and a failed one is not journaled,
 * since the call answers the owner at once and keeps no work to try again (TRV-42, CL-TRV-31).
 */
type BotRecording = 'journaled' | 'counted_only';

/** What a call to the bot sends and records: the messages it counts and what it writes. */
type BotCallSpec = Readonly<{ messageCount: number; recording: BotRecording }>;

/**
 * Whether `error` is a failed call of the bot (TRV-41): the service could not be reached or
 * failed, left a request unanswered until the deadline (`timeout`), or refused the token the app
 * sent. Another answer is no failure: `aborted` is an interrupted call, never sent or stopped by
 * its caller (CL-TRV-31), `rate_limited` is a refusal for quota (TRV-06), `blocked` and
 * `chat_not_found` are the state of the chat, which breaks the link (TEL-37), and `too_long`,
 * `delete_refused` and `webhook_conflict` answer about the request.
 */
function isFailedCall(error: TelegramError): boolean {
  return (
    error.kind === 'unreachable' ||
    error.kind === 'timeout' ||
    error.kind === 'unauthorized' ||
    error.kind === 'bot_deactivated'
  );
}

/** Journals a failed call of the bot in a transaction of its own, which holds no data (TRV-41, TRV-44). */
async function journalFailedCall(db: Database, error: TelegramError): Promise<void> {
  await db.transaction(async (tx) =>
    record(tx, {
      messageKey: 'service_call_failed',
      params: { service: 'notifications' },
      technicalDetails: { service: 'notifications', errorCode: error.kind },
    }),
  );
}

async function guardedCall<T>(
  db: Database,
  { messageCount, recording }: BotCallSpec,
  call: () => Promise<TelegramOutcome<T>>,
): Promise<Result<T, BotUnavailable>> {
  const guarded = await withQuota(
    db,
    { service: 'telegram', estimate: { messages: messageCount }, priority: false },
    call,
  );
  if (!guarded.ok) {
    return err({ kind: 'deferred', availableAt: guarded.error.availableAt });
  }
  const outcome = guarded.value;
  if (outcome.ok) {
    return ok(outcome.value);
  }
  if (recording === 'journaled' && isFailedCall(outcome.error)) {
    await journalFailedCall(db, outcome.error);
  }
  return err({ kind: 'failed', error: outcome.error });
}

/**
 * Makes `call` to the bot within the quota of Telegram, counting the `messageCount` messages it sends
 * (TRV-03, TRV-04): its answer, or why it gave none. A call that failed (`unreachable`,
 * `timeout`, `unauthorized` or `bot_deactivated`) is journaled once as `service_call_failed`, in a
 * transaction of its own after the quota guard recorded the call, and its failure is returned
 * unchanged (TRV-41, TRV-44); a deferred call was not made and writes none, and neither does an
 * interrupted one (`aborted`), which is no failure (CL-TRV-31). Every caller that
 * keeps work to try again uses it, so that a new caller cannot forget the entry; a call that
 * answers the owner at once uses `callBotForOwner` (TRV-42, CL-TRV-31).
 */
export async function callBot<T>(
  db: Database,
  messageCount: number,
  call: () => Promise<TelegramOutcome<T>>,
): Promise<Result<T, BotUnavailable>> {
  return guardedCall(db, { messageCount, recording: 'journaled' }, call);
}

/**
 * Makes `call` to the bot as `callBot` does, with the writer off: the quota guard counts the call
 * and a failed one is not journaled, since the call answers the owner at once and keeps no work to
 * try again, so that the sentence of the entry, "the work that needs it is kept and tried again
 * later", would be false of it (TRV-41, TRV-42, CL-TRV-31). The installation check, the read of
 * the bot's name and the owner's "I tapped Start" make their calls through it.
 */
export async function callBotForOwner<T>(
  db: Database,
  messageCount: number,
  call: () => Promise<TelegramOutcome<T>>,
): Promise<Result<T, BotUnavailable>> {
  return guardedCall(db, { messageCount, recording: 'counted_only' }, call);
}

/**
 * The bot's username, read with `getMe` within the quota of Telegram, which the deep link
 * names and the installation check shows (TEL-29, TRV-03). It answers the owner at once, so a
 * failed read is counted and not journaled (TRV-42).
 */
export async function botUsername(
  db: Database,
  { bot, ctx }: BotCall,
): Promise<Result<string, BotUnavailable>> {
  const answer = await callBotForOwner(db, 0, async () => bot.getMe(ctx));
  return answer.ok ? ok(answer.value.username) : answer;
}

/** The expiry of the code still pending, unused and unexpired at `at`, if one is (TEL-29). */
async function pendingCodeExpiry(db: Database, at: EpochMs): Promise<EpochMs | null> {
  const live = and(isNull(telegramLinkCodes.usedAt), gt(telegramLinkCodes.expiresAt, new Date(at)));
  const [code] = await db
    .select({ expiresAt: telegramLinkCodes.expiresAt })
    .from(telegramLinkCodes)
    .where(live)
    .orderBy(desc(telegramLinkCodes.expiresAt))
    .limit(1);
  return code === undefined ? null : epoch(code.expiresAt);
}

/**
 * The state of the link that the settings and Home's banners show (TEL-32, TEL-37): a link
 * awaiting a code that expired unused is not linked (TEL-29).
 */
export async function linkStatus(db: Database): Promise<LinkStatus> {
  const [link] = await db.select().from(telegramLinks);
  if (link === undefined) {
    return { status: 'not_linked', lastSuccessfulSendAt: null };
  }
  const lastSuccessfulSendAt = epochOrNull(link.lastSuccessfulSendAt);
  const since = epoch(link.statusChangedAt);
  switch (link.status) {
    case 'linked': {
      const codeExpiresAt = await pendingCodeExpiry(db, now());
      return { status: 'linked', since, codeExpiresAt, lastSuccessfulSendAt };
    }
    case 'broken': {
      return { status: 'broken', since, lastSuccessfulSendAt };
    }
    case 'awaiting_confirmation': {
      const codeExpiresAt = await pendingCodeExpiry(db, now());
      return codeExpiresAt === null
        ? { status: 'not_linked', lastSuccessfulSendAt }
        : { status: 'awaiting_confirmation', codeExpiresAt, lastSuccessfulSendAt };
    }
    case 'not_linked': {
      return { status: 'not_linked', lastSuccessfulSendAt };
    }
  }
}

/** The number of messages in failure, which Home's banner shows (TEL-32, TEL-36). */
export async function failedCount(db: Database): Promise<number> {
  return db.$count(notificationMessages, eq(notificationMessages.status, 'failed'));
}

/**
 * The message log, newest first, of one status or of all (TEL-33, TEL-34): each message's kind,
 * status, dates, failure reason and discard reason, never a text.
 */
export async function messages(db: Database, filter: MessageFilter = {}): Promise<MessageView[]> {
  const rows = await db
    .select()
    .from(notificationMessages)
    .where(filter.status === undefined ? undefined : eq(notificationMessages.status, filter.status))
    .orderBy(desc(notificationMessages.createdAt), desc(notificationMessages.id));
  return rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    status: row.status,
    createdAt: epoch(row.createdAt),
    scheduledSendAt: epochOrNull(row.scheduledSendAt),
    sentAt: epochOrNull(row.sentAt),
    lastFailureAt: epochOrNull(row.lastFailureAt),
    lastFailureReason: row.lastFailureReason,
    discardReason: row.discardReason,
  }));
}
