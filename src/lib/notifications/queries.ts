// The reads of the Telegram notifications (module map §2.5): the link's state for the settings
// screen and Home's banners (TEL-32, TEL-36, TEL-37), the message log (TEL-33, TEL-34), and the
// bot's username for the deep link and the installation check (TEL-29). Nothing here changes
// the link or a message.

import { and, desc, eq, gt, isNull } from 'drizzle-orm';

import { notificationMessages, telegramLinkCodes, telegramLinks } from '@/lib/db';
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
 * Makes `call` to the bot within the quota of Telegram, counting the `messageCount` messages it sends
 * (TRV-03, TRV-04): its answer, or why it gave none.
 */
export async function callBot<T>(
  db: Database,
  messageCount: number,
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
  return outcome.ok ? ok(outcome.value) : err({ kind: 'failed', error: outcome.error });
}

/**
 * The bot's username, read with `getMe` within the quota of Telegram, which the deep link
 * names and the installation check shows (TEL-29, TRV-03).
 */
export async function botUsername(
  db: Database,
  { bot, ctx }: BotCall,
): Promise<Result<string, BotUnavailable>> {
  const answer = await callBot(db, 0, async () => bot.getMe(ctx));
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
