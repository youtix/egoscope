// The save of a checked research result (IMP-30): its pieces, composed in the caller's
// transaction in the one order that they allow. It has no rule of its own.
import 'server-only';

import { recordImport } from '@/lib/backtests';
import { ok } from '@/lib/result';
import { now } from '@/lib/time';

import { recordEvents } from './save-events';
import { followSave } from './save-follow-up';
import { lockAndJudge } from './save-judgment';
import { deleteReplaced } from './save-replacement';
import { writeImport, writeOutcomes } from './save-trace';

import type { Preview } from './preview-content';
import type { SaveInput } from './save-judgment';
import type { SaveRefusal } from './save-refusals';
import type { ExchangeDate } from '@/lib/ai-exchange';
import type { Transaction } from '@/lib/db';
import type { Result } from '@/lib/result';

/** What a save answers: the import written, its number, and the events that the owner declined, which are stored nowhere. */
export type SaveAnswer = Readonly<{
  importId: number;
  importNumber: number;
  notRecordedCount: number;
}>;

/** The public dates of the events that `preview` adds; a duplicate, which only brings sources, gives none. */
function addedDates({ events }: Preview): readonly ExchangeDate[] {
  return events
    .filter((event) => 'eventTypeId' in event)
    .map(({ event: { publicDate } }) => publicDate);
}

/**
 * Records the coverage and the state of the request of the import `importId` (BKT-10,
 * BKT-13, IMP-08). The save is judged and its rows are written, so a refusal is a bug.
 */
async function recordCoverage(
  tx: Transaction,
  { importId, preview, input }: Readonly<{ importId: number; preview: Preview; input: SaveInput }>,
): Promise<void> {
  const recorded = await recordImport(tx, {
    importId,
    retainedPeriods: preview.coverage.retainedPeriods,
    isCanceledRequestConfirmed: input.confirmations.canceledRequest,
  });
  if (!recorded.ok) {
    throw new Error(`The coverage of a judged import was refused: ${recorded.error}.`);
  }
}

/**
 * Saves, in the caller's transaction `tx`, the research result that the owner checked and
 * confirmed (IMP-03, IMP-08, IMP-24, IMP-28 to IMP-31, IMP-34, IMP-37, BKT-10, BKT-13,
 * BKT-23, CL-IHM-18, CL-IMP-20, CL-IMP-28): locks and judges it, then writes the import
 * under its next number, deletes the events that a replacement replaces, records the
 * events, their outcomes, the coverage and the request imported, and asks what follows. Every
 * refusal comes before the first write.
 *
 * The caller owns the transaction: a throw or a refusal must roll it back, so that the
 * save is whole or leaves nothing. Once it has committed, the caller requests the runs of
 * `recalculation` and `statistics-fetch`; the save requests none.
 *
 * A saved event that the preview matched, deleted on another device while an addition is
 * being saved, makes the save throw, and the next attempt with the old digest is refused
 * as out of date, with the new preview to confirm.
 */
export async function save(
  tx: Transaction,
  input: SaveInput,
): Promise<Result<SaveAnswer, SaveRefusal>> {
  const judged = await lockAndJudge(tx, input);
  if (!judged.ok) {
    return judged;
  }
  const computed = judged.value;
  const { preview, replacement } = computed;
  const { importId, importNumber } = await writeImport(tx, { computed, importedAt: now() });
  // The tally exits name the import, whose row comes first; the new events come after, so
  // that recording them reads only the saved events that stay.
  if (replacement !== null) {
    await deleteReplaced(tx, { importId, replacement });
  }
  const { recorded, sourcesWritten } = await recordEvents(tx, { importId, computed });
  await writeOutcomes(tx, { importId, computed, answers: input.decisions.answers, recorded });
  await recordCoverage(tx, { importId, preview, input });
  await followSave(tx, {
    requestId: preview.request.id,
    playerId: preview.request.player.id,
    importId,
    newEventDates: addedDates(preview),
    sourcesWritten,
  });
  return ok({ importId, importNumber, notRecordedCount: preview.tally.notRecorded });
}
