// The end of the quiet hours (TEL-20, CL-TEL-31, notifications domain model §2.2): the messages
// deferred to it leave as if born of one pass, a single one alone, the others in one quiet-hours
// digest that takes over their event rows. The catch-up keeps the place the delivery gives it.
// Internal to the module.

import { and, asc, eq, inArray, lte, min, ne } from 'drizzle-orm';

import { notificationMessageEvents, notificationMessages } from '@/lib/db';
import { getParams } from '@/lib/params';
import { toEpochMs } from '@/lib/time';

import { journalGrouped } from './dispatch-write';
import { groupPass } from './restraint';

import type { Transaction } from '@/lib/db';
import type { EpochMs } from '@/lib/time';

type Deferred = Readonly<{
  id: number;
  kind: (typeof notificationMessages.$inferSelect)['kind'];
  isUrgent: boolean;
}>;

/** The deferred messages released at `at`, held, by the end of quiet hours each waits for. */
async function releasedAt(tx: Transaction, at: EpochMs) {
  const { id, kind, isUrgent, status, scheduledSendAt } = notificationMessages;
  const due = lte(scheduledSendAt, new Date(at));
  const rows = await tx
    .select({ id, kind, isUrgent, scheduledSendAt })
    .from(notificationMessages)
    .where(and(eq(status, 'deferred'), ne(kind, 'catch_up'), due))
    .orderBy(asc(scheduledSendAt), asc(id))
    .for('update');
  const ends = new Map<number, Deferred[]>();
  for (const { scheduledSendAt: end, ...message } of rows) {
    // Every row read has its end: lte keeps no null.
    const key = Number(end);
    ends.set(key, [...(ends.get(key) ?? []), message]);
  }
  return ends;
}

/**
 * Moves the event rows of the messages `ids` to the digest `digestId` (CL-TEL-31): one row per
 * event is repointed, and a second row of the same event deleted, since the digest names each
 * event once (`notification_message_events_uq`).
 */
async function moveEvents(tx: Transaction, ids: readonly number[], digestId: number) {
  const { id, messageId, playerEventId } = notificationMessageEvents;
  const firsts = tx
    .select({ id: min(id) })
    .from(notificationMessageEvents)
    .where(inArray(messageId, [...ids]))
    .groupBy(playerEventId);
  await tx
    .update(notificationMessageEvents)
    .set({ messageId: digestId })
    .where(inArray(id, firsts));
  await tx.delete(notificationMessageEvents).where(inArray(messageId, [...ids]));
}

/**
 * Groups `messages`, deferred to the end of quiet hours `end`, into the quiet-hours digest of
 * that end, written at `at` (TEL-20); gives the messages that leave alone, all of them when
 * the end has its digest already.
 */
async function groupIntoDigest(
  tx: Transaction,
  messages: readonly Deferred[],
  { at, end }: Readonly<{ at: EpochMs; end: EpochMs }>,
): Promise<readonly Deferred[]> {
  const params = await getParams(tx);
  const threshold = params.get('notifications.alertGroupingThreshold');
  const { alone, digest } = groupPass(messages, threshold);
  if (digest.length === 0) {
    return alone;
  }
  const values = {
    kind: 'quiet_hours_digest',
    createdAt: new Date(at),
    scheduledSendAt: new Date(end),
  } as const;
  const [created] = await tx
    .insert(notificationMessages)
    .values(values)
    .onConflictDoNothing()
    .returning({ id: notificationMessages.id });
  if (created === undefined) {
    return messages;
  }
  const ids = digest.map(({ id }) => id);
  const set = { status: 'grouped', groupedIntoMessageId: created.id } as const;
  await tx.update(notificationMessages).set(set).where(inArray(notificationMessages.id, ids));
  await moveEvents(tx, ids, created.id);
  await journalGrouped(tx, digest);
  return alone;
}

/**
 * Releases at `at` the messages deferred to an end of quiet hours that has come (TEL-20,
 * CL-TEL-31): those of one end leave as if born of one pass, a single one alone and to send,
 * the others grouped into one quiet-hours digest, which their event rows move to, with a
 * journal entry each. The catch-up is left to the delivery.
 */
export async function releaseDeferred(tx: Transaction, at: EpochMs): Promise<void> {
  const ends = await releasedAt(tx, at);
  for (const [end, messages] of ends) {
    const alone = await groupIntoDigest(tx, messages, { at, end: toEpochMs(end) });
    const ids = alone.map(({ id }) => id);
    if (ids.length === 0) {
      continue;
    }
    const to = { status: 'to_send' } as const;
    await tx.update(notificationMessages).set(to).where(inArray(notificationMessages.id, ids));
  }
}
