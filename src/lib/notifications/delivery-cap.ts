// The owner's day of a send (TEL-22, CL-TEL-07) and the records of a message that leaves or is
// discarded (TEL-33, TEL-34): the count of the day, the daily cap with its single message, the
// columns of a sent message and its one journal entry. Internal to the module: every function
// runs in the transaction of its caller, which holds the link, then the message, then the day.

import { eq, sql } from 'drizzle-orm';

import { notificationDailyCounts, notificationMessages, telegramLinks } from '@/lib/db';
import { record } from '@/lib/journal';
import { getParam } from '@/lib/params';
import { userDay } from '@/lib/time';

import { categoryOf } from './linking';
import { capDecision, isCountedTowardCap } from './restraint';

import type { NotificationMessageRow } from './types';
import type { Transaction } from '@/lib/db';
import type { JournalEntryInput } from '@/lib/journal';
import type { EpochMs, IsoDate } from '@/lib/time';

type MessageKind = NotificationMessageRow['kind'];
/** A message that the caller holds, as the records read it. */
type HeldMessage = Readonly<Pick<NotificationMessageRow, 'id' | 'kind'>>;
/** A kind that the journal names by itself, since it has no category. */
type ServiceMessageKind = Extract<
  JournalEntryInput,
  { messageKey: 'telegram_service_message_sent' }
>['params']['message'];

/** The owner's day of a send: its counted sends, and whether it has its cap message. */
type HeldDay = Readonly<{ capDay: IsoDate; sentCount: number; capMessageExists: boolean }>;

/** What the daily cap makes of a message, and the message that leaves in its place, if any. */
type CapOutcome =
  | Readonly<{ kind: 'send'; capDay: IsoDate }>
  | Readonly<{ kind: 'discarded' }>
  | Readonly<{
      kind: 'cap_message';
      capDay: IsoDate;
      message: Readonly<{ id: number; kind: typeof CAP_MESSAGE; capDay: IsoDate }>;
    }>;

/** The day that a send counts on, and its instant. */
type SendDay = Readonly<{ capDay: IsoDate; sentAt: EpochMs }>;

/** What a message that Telegram confirmed keeps (TEL-33). */
type Delivery = SendDay & Readonly<{ chat: number; text: string; telegramMessageId: number }>;

// The only row of telegram_links (TEL-01).
const LINK_ID = 1;
const CAP_MESSAGE = 'daily_cap_reached';

/** The kinds without a category, which the journal names by their kind (TEL-16, TEL-34). */
export const SERVICE_MESSAGE_KINDS: readonly ServiceMessageKind[] = [
  'link_confirmation',
  'test_message',
  'pass_digest',
  'quiet_hours_digest',
  'catch_up',
  'daily_cap_reached',
  'chat_unlinked_notice',
];

/** The value that a query or a list always gives; its absence is a bug, thrown as `problem`. */
function present<T>(value: T | undefined, problem: string): T {
  if (value === undefined) {
    throw new Error(problem);
  }
  return value;
}

/**
 * Holds the owner's day of `at`, in the zone in force, until the transaction ends, its row created
 * when missing (TEL-22, CL-TEL-07, notifications domain model §1.6): two senders never take the
 * same slot of the cap. Whether the day has its cap message, whatever its status, is read once the
 * day is held, so that two senders never both find none.
 */
export async function holdDay(tx: Transaction, at: EpochMs): Promise<HeldDay> {
  const capDay = userDay(at, await getParam(tx, 'display.timeZone'));
  const [day] = await tx
    .insert(notificationDailyCounts)
    .values({ capDay })
    .onConflictDoUpdate({
      target: notificationDailyCounts.capDay,
      set: { sentCount: sql`${notificationDailyCounts.sentCount}` },
    })
    .returning({ sentCount: notificationDailyCounts.sentCount });
  const { sentCount } = present(day, 'The upsert of the count of a day returned no row.');
  const capMessages = await tx
    .select({ id: notificationMessages.id })
    .from(notificationMessages)
    .where(eq(notificationMessages.capDay, capDay));
  return { capDay, sentCount, capMessageExists: capMessages.length > 0 };
}

/** The one entry of a message that became `status`: its category or its kind, never its text (TEL-34). */
function entryOf({ id, kind }: HeldMessage, status: 'sent' | 'discarded'): JournalEntryInput {
  const category = categoryOf(kind);
  if (category !== undefined) {
    const messageKey = `telegram_message_${status}` as const;
    return { messageKey, notificationMessageId: id, params: { category } };
  }
  const message = present(
    SERVICE_MESSAGE_KINDS.find((each) => each === kind),
    `The message kind ${kind} has neither a category nor a name in the journal.`,
  );
  const messageKey = `telegram_service_message_${status}` as const;
  return { messageKey, notificationMessageId: id, params: { message } };
}

/**
 * Discards for good the held `message`, whose fact no longer holds or which the daily cap stops
 * (TEL-22, TEL-23, TEL-33), and journals it once, by its category or its kind (TEL-34).
 */
export async function discardHeld(
  tx: Transaction,
  message: HeldMessage,
  reason: 'moot' | 'daily_cap',
): Promise<void> {
  await tx
    .update(notificationMessages)
    .set({ status: 'discarded', discardReason: reason })
    .where(eq(notificationMessages.id, message.id));
  await record(tx, entryOf(message, 'discarded'));
}

/** Writes the single cap message of `capDay`, to send since `at`, and journals the cap reached. */
async function createCapMessage(tx: Transaction, capDay: IsoDate, at: EpochMs) {
  const [created] = await tx
    .insert(notificationMessages)
    .values({ kind: CAP_MESSAGE, capDay, createdAt: new Date(at) })
    .returning({ id: notificationMessages.id });
  const { id } = present(created, 'The insert of the cap message returned no row.');
  await record(tx, { messageKey: 'telegram_daily_cap_reached' });
  return { id, kind: CAP_MESSAGE, capDay } as const;
}

/**
 * Applies the daily cap to the held `message` about to leave at `at`, the owner's day held until
 * the transaction ends (TEL-22, CA-TEL-17, CL-TEL-07). Below the cap, and always for a kind that it
 * does not count, the message leaves, on the day given; at the cap it is discarded, urgent or not,
 * and the first one of the day brings the day's single cap message, which the caller sends in its
 * place.
 */
export async function applyCap(
  tx: Transaction,
  message: HeldMessage,
  at: EpochMs,
): Promise<CapOutcome> {
  const day = await holdDay(tx, at);
  const { capDay } = day;
  const decision = capDecision(message.kind, day, await getParam(tx, 'notifications.dailyCap'));
  if (decision === 'send') {
    return { kind: 'send', capDay };
  }
  await discardHeld(tx, message, 'daily_cap');
  return decision === 'send_cap_message'
    ? { kind: 'cap_message', capDay, message: await createCapMessage(tx, capDay, at) }
    : { kind: 'discarded' };
}

/**
 * Counts a message of `kind` sent at `sentAt` (TEL-22, CL-TEL-07): one more on the held day
 * `capDay` when the cap counts the kind, and the link's last successful send, which is no change
 * of the link and leaves its version as it is (CL-IHM-18).
 */
export async function countSent(
  tx: Transaction,
  kind: MessageKind,
  { capDay, sentAt }: SendDay,
): Promise<void> {
  if (isCountedTowardCap(kind)) {
    await tx
      .update(notificationDailyCounts)
      .set({ sentCount: sql`${notificationDailyCounts.sentCount} + 1` })
      .where(eq(notificationDailyCounts.capDay, capDay));
  }
  await tx
    .update(telegramLinks)
    .set({ lastSuccessfulSendAt: new Date(sentAt) })
    .where(eq(telegramLinks.id, LINK_ID));
}

/**
 * Records that Telegram confirmed the held `message` (TEL-33, TEL-34): its instant, its text, its
 * chat and its Telegram identifier, which a sent message keeps together; its count on the day; and
 * its one journal entry, by its category or its kind, without the text or the chat.
 */
export async function recordSent(
  tx: Transaction,
  message: HeldMessage,
  delivery: Delivery,
): Promise<void> {
  const { sentAt, chat, text, telegramMessageId } = delivery;
  await tx
    .update(notificationMessages)
    .set({ status: 'sent', sentAt: new Date(sentAt), text, chatId: chat, telegramMessageId })
    .where(eq(notificationMessages.id, message.id));
  await countSent(tx, message.kind, delivery);
  await record(tx, entryOf(message, 'sent'));
}
