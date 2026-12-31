// The deletion step of a withdrawal and of a player-data deletion (CL-TEL-09): Telegram is asked
// once to delete each sent message it is given, and the answers are counted. Nothing is stored,
// logged or journaled (CL-DSN-13): the calls go through `callBotForOwner`, since the journal entry
// of `callBot` says that the work is kept and tried again later, which is false of a request made
// once.

import { telegram } from '@/lib/telegram';
import { now, toEpochMs } from '@/lib/time';

import { callBotForOwner } from './queries';

import type { Database } from '@/lib/db';
import type { CallContext, Telegram, TelegramAccess } from '@/lib/telegram';
import type { EpochMs } from '@/lib/time';

// The three types below repeat those of the withdrawal, which takes `deleteMessagesAbout` as its
// `TelegramDeletionStep`: `notifications` comes before `withdrawal` in the order of the modules
// and may not import it, even for a type.

/** A sent message that Telegram is asked to delete (TEL-38, CL-TEL-09). */
export type SentMessage = Readonly<{
  messageId: number;
  chatId: number;
  telegramMessageId: number;
  sentAt: EpochMs;
  isDigest: boolean;
}>;

/** A message that Telegram refused to delete or could not be reached for (CL-DSN-13, CL-TEL-09). */
export type MessageLeft = Readonly<{ sentAt: EpochMs; isDigest: boolean }>;

/** What the deletion requests gave, the messages in the order they were given (CL-TEL-09). */
export type DeletionOutcome = Readonly<{
  deletedCount: number;
  refused: readonly MessageLeft[];
  unreachable: readonly MessageLeft[];
}>;

// The function of the host stops at 300 seconds (`FUNCTION_LIMIT_MS`) and the erasure that follows
// the deletion needs its share: the requests of one list get 120 seconds in all.
const DELETION_BUDGET_MS = 120_000;
// One request that Telegram leaves unanswered must not take the whole budget of the list.
const DELETION_REQUEST_BUDGET_MS = 10_000;
// The longest wait for the quota of Telegram: the one second over which it counts the messages
// sent, so that a deletion can follow the messages that took that second.
const QUOTA_WAIT_MAX_MS = 1000;
// A timer can fire a little before its delay: the wait ends this much past the quota's instant.
const TIMER_SLACK_MS = 10;

/** What became of one message. */
type Fate = 'deleted' | 'refused' | 'unreachable';

/** What every request of one list is made with, and the end of the list's budget. */
type Deletion = Readonly<{ db: Database; bot: Telegram; end: EpochMs }>;

/** Resolves once `ms` milliseconds have passed. */
async function pause(ms: number): Promise<void> {
  await new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/** The context of one request: its own budget, cut at the end of the list's budget. */
function requestContext(end: EpochMs): CallContext {
  return {
    deadline: toEpochMs(Math.min(now() + DELETION_REQUEST_BUDGET_MS, end)),
    signal: AbortSignal.timeout(DELETION_REQUEST_BUDGET_MS),
  };
}

/**
 * Asks Telegram to delete `message` in the chat it was sent to. A call that the quota holds back
 * never left: held back for a second at most, it waits and is tried once more.
 */
async function askOnce({ db, bot, end }: Deletion, message: SentMessage): Promise<Fate> {
  const request = { chat: message.chatId, messageId: message.telegramMessageId };
  const attempt = async () =>
    callBotForOwner(db, 0, async () => bot.deleteMessage(requestContext(end), request));
  let answer = await attempt();
  if (!answer.ok && answer.error.kind === 'deferred' && answer.error.availableAt !== null) {
    const waitMs = answer.error.availableAt - now();
    if (waitMs <= QUOTA_WAIT_MAX_MS) {
      await pause(waitMs + TIMER_SLACK_MS);
      answer = await attempt();
    }
  }
  if (answer.ok) {
    return 'deleted';
  }
  const { error } = answer;
  return error.kind === 'failed' && error.error.kind === 'delete_refused'
    ? 'refused'
    : 'unreachable';
}

/**
 * `deleteMessagesAbout` with the bot that `access` gives, which the tests choose. Kept out of the
 * module's barrel (TEL-38, CL-TEL-09).
 */
export async function deleteMessagesWith(
  db: Database,
  access: TelegramAccess,
  sent: readonly SentMessage[],
): Promise<DeletionOutcome> {
  const end = toEpochMs(now() + DELETION_BUDGET_MS);
  let deletedCount = 0;
  const refused: MessageLeft[] = [];
  const unreachable: MessageLeft[] = [];
  const left = { refused, unreachable };
  for (const message of sent) {
    const fate =
      access.ok && now() < end
        ? await askOnce({ db, bot: access.bot, end }, message)
        : 'unreachable';
    if (fate === 'deleted') {
      deletedCount += 1;
    } else {
      left[fate].push({ sentAt: message.sentAt, isDigest: message.isDigest });
    }
  }
  return { deletedCount, refused, unreachable };
}

/**
 * Asks Telegram once to delete each of the `sent` messages, one after the other, whatever its
 * age and even in a chat no longer linked (TEL-38, CL-TEL-09): a message deleted or no longer
 * found is counted, and each one Telegram refused or could not be reached for is given with its
 * send instant and digest flag, stored nowhere (CL-DSN-13). Call it outside any transaction, which
 * the types do not enforce: a `Transaction` is accepted as the `Database`, and no transaction
 * may stay open over a request to Telegram (TEL-38, CL-TEL-09, CL-DSN-13).
 */
export async function deleteMessagesAbout(
  db: Database,
  sent: readonly SentMessage[],
): Promise<DeletionOutcome> {
  return deleteMessagesWith(db, telegram(), sent);
}
