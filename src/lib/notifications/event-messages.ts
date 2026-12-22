// The messages about an event that a dismissal abandons (TEL-38): the lock of the rows that
// tie the event to messages, then of those messages, and the discard as moot that journals
// each message that was waiting to go (notifications domain model §1.8 and §2.2, CL-TEL-31).

import { asc, eq, inArray } from 'drizzle-orm';

import { notificationMessageEvents, notificationMessages } from '@/lib/db';
import { record } from '@/lib/journal';

import { categoryOf } from './linking';

import type { NotificationMessageRow } from './types';
import type { Transaction } from '@/lib/db';
import type { PlayerEventId } from '@/lib/stats-engine';

/** What a discard abandons the pending messages of: an event, by its identifier. */
export type DiscardTarget = Readonly<{ kind: 'event'; eventId: PlayerEventId }>;

/** Why the pending messages of a target are abandoned: the event was dismissed (TEL-38). */
export type DiscardCause = 'dismissal';

type MessageStatus = NotificationMessageRow['status'];
type MessageKind = NotificationMessageRow['kind'];

/** The statuses of a message that may still go out, for the module (domain model §2.2). */
export const PENDING: ReadonlySet<MessageStatus> = new Set(['to_send', 'deferred', 'failed']);
// The statuses whose discard the journal records; a failed message's is silent (§2.2).
const JOURNALED: ReadonlySet<MessageStatus> = new Set(['to_send', 'deferred']);
// The messages that carry several facts: each drops the line of a fact that no longer
// holds when it is sent, and is never discarded for one of them (TEL-23, CL-TEL-12).
const GROUPING_KINDS: ReadonlySet<MessageKind> = new Set([
  'pass_digest',
  'quiet_hours_digest',
  'catch_up',
]);
const MOOT = { status: 'discarded', discardReason: 'moot' } as const;

/**
 * Locks the rows that tie the event `eventId` to messages, FOR UPDATE in ascending id, and
 * gives the messages they name, in that order; the first step of every change of the
 * messages about an event, before their messages are locked (TEL-38, CL-TEL-31).
 */
export async function lockEventRows(
  tx: Transaction,
  eventId: PlayerEventId,
): Promise<readonly number[]> {
  const rows = await tx
    .select({ messageId: notificationMessageEvents.messageId })
    .from(notificationMessageEvents)
    .where(eq(notificationMessageEvents.playerEventId, eventId))
    .orderBy(asc(notificationMessageEvents.id))
    .for('update');
  return rows.map(({ messageId }) => messageId);
}

/**
 * Locks the messages `messageIds`, FOR UPDATE in ascending id, then discards as moot those
 * that are still pending and carry one fact, a digest or a catch-up going out without the
 * line; journals each one that was to send or deferred and whose kind has a category, and
 * none that had failed. A message in any other status keeps it (TEL-38, CL-TEL-30, domain
 * model §2.2).
 */
export async function discardAsMoot(tx: Transaction, messageIds: readonly number[]): Promise<void> {
  if (messageIds.length === 0) {
    return;
  }
  const locked = await tx
    .select({
      id: notificationMessages.id,
      kind: notificationMessages.kind,
      status: notificationMessages.status,
    })
    .from(notificationMessages)
    .where(inArray(notificationMessages.id, [...messageIds]))
    .orderBy(asc(notificationMessages.id))
    .for('update');
  const discarded = locked.filter(
    ({ kind, status }) => PENDING.has(status) && !GROUPING_KINDS.has(kind),
  );
  if (discarded.length === 0) {
    return;
  }
  const ids = discarded.map(({ id }) => id);
  await tx.update(notificationMessages).set(MOOT).where(inArray(notificationMessages.id, ids));
  for (const { id, kind, status } of discarded) {
    const category = categoryOf(kind);
    if (category === undefined || !JOURNALED.has(status)) {
      continue;
    }
    const entry = { notificationMessageId: id, params: { category } };
    await record(tx, { messageKey: 'telegram_message_discarded', ...entry });
  }
}

type DiscardPendingFor = (
  tx: Transaction,
  target: DiscardTarget,
  cause: DiscardCause,
) => Promise<void>;

/**
 * Abandons the pending single messages that name the dismissed event, in the caller's
 * transaction (TEL-38, module map §1.7): its rows, then the messages they name, locked in
 * ascending id, so that a send in progress either commits first or finds its message
 * discarded. A digest or a catch-up drops the event's line when it is sent (TEL-23,
 * CL-TEL-12); every event row stays, for a later withdrawal (domain model §1.8). Every
 * cause discards alike, so the body reads the target alone.
 */
export const discardPendingFor: DiscardPendingFor = async (tx, { eventId }) => {
  await discardAsMoot(tx, await lockEventRows(tx, eventId));
};
