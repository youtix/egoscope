// The owner's deletion of a historical event (IMP-33): the write through `events`, the erasure
// of the case it empties through `sensitivity`, the journal entry and the recalculation.
import 'server-only';

import { deleteHistorical as deleteHistoricalEvent } from '@/lib/events';
import { record } from '@/lib/journal';
import { lockPlayerOfEvent } from '@/lib/players';
import { eraseEventData } from '@/lib/sensitivity';

import { recalculate } from './historical-edit';

import type { Transaction } from '@/lib/db';
import type { DeletionRefusal, ErasedEvent, HistoricalDeletion } from '@/lib/events';
import type { Result } from '@/lib/result';

/**
 * Deletes the historical event `eventId` by the owner's hand, in the caller's transaction
 * `tx`, for one of the closed reasons of IMP-33, `other` with its short precision, if its
 * version is still the one the page showed (CL-IHM-18): `events.deleteHistorical` refuses
 * any other reason, a detected or calendar-derived event and a stale version, and keeps
 * the trace of the deletion date, the reason, the type and the public date. The case that
 * the deletion empties goes with it, and a case that keeps other events stays as it was
 * (IMP-33, CL-VUE-03); the import's trace stays (IMP-31). A deletion is journaled and
 * recalculates the player's profiles of its type (IMP-33, CL-SEN-17). It locks the
 * player's row before the event's, then the case's.
 */
export async function deleteHistorical(
  tx: Transaction,
  eventId: number,
  deletion: HistoricalDeletion,
): Promise<Result<ErasedEvent, DeletionRefusal>> {
  await lockPlayerOfEvent(tx, eventId);
  const deleted = await deleteHistoricalEvent(tx, eventId, deletion);
  if (deleted.ok) {
    await eraseEventData(tx, deleted.value.caseId, 'manual_deletion');
    await record(tx, { messageKey: 'historical_event_deleted' });
    await recalculate(tx, deleted.value.playerId, [deleted.value.eventTypeId]);
  }
  return deleted;
}
