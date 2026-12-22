// The derivation reaction of the notifications: a calendar-derived event that the
// derivation drops takes its pending single messages and its event rows with it, so that
// its deletion is never blocked (CL-TEL-30, CL-TEL-31, notifications domain model §1.8).

import { eq } from 'drizzle-orm';

import { notificationMessageEvents } from '@/lib/db';
import { ok } from '@/lib/result';

import { discardAsMoot, lockEventRows } from './event-messages';

import type { DerivationDrop } from '@/lib/calendar-events';
import type { Transaction } from '@/lib/db';
import type { Result } from '@/lib/result';

/**
 * The derivation reaction: before the dropped calendar event is deleted, discards the
 * pending single messages that name it and deletes every row that ties it to a message, so
 * that their reference never blocks its deletion; a digest or a catch-up goes out without
 * its line, and a sent message keeps its text (TEL-38, CL-TEL-30, CL-TEL-31, CL-SUI-14,
 * CL-TRV-24). It reads the event alone, and never fails.
 */
export async function onCalendarEventDropped(
  tx: Transaction,
  drop: DerivationDrop,
): Promise<Result<undefined, never>> {
  await discardAsMoot(tx, await lockEventRows(tx, drop.eventId));
  await tx
    .delete(notificationMessageEvents)
    .where(eq(notificationMessageEvents.playerEventId, drop.eventId));
  return ok(undefined);
}
