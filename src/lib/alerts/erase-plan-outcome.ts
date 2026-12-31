// The outcome of a case that an erased event shares with another event of its sheet
// (CL-ALE-25): what moves to the next outcome of the case instead of going with the event.
// Decided on the rows of one sheet, with no read and no write.
import 'server-only';

import { oncePerCase } from './sheet-values';

import type { ConcernedSheet } from './erase-plan-rows';

/**
 * What moves to the next outcome of a shared case (CL-ALE-25): the profile after the game
 * and the `outcome_recorded` entry, null for the one that does not move; never both null.
 */
export type OutcomeMove = Readonly<{
  toOutcomeId: number;
  toEventId: number;
  snapshotId: number | null;
  updateId: number | null;
}>;

/**
 * What the erasure of an event moves to the next outcome of its case on the sheet, or null
 * when nothing moves (ALE-30, CL-ALE-25). The next outcome is the one that the sheet then
 * shows for the case, that of the lowest event id, dismissed or not; an event with no case
 * shares nothing. The snapshot moves unless that outcome holds its own, and the entry unless
 * one names that event already, since an outcome recorded earlier stays as it is (CL-ALE-26).
 * Of several entries that name the erased event, as a merge can leave, the one with the
 * highest id moves.
 *
 * It reads no date: the caller leaves out of `updates` the entries that go for theirs.
 */
export function outcomeMoveOf(
  { outcomes, updates }: Pick<ConcernedSheet, 'outcomes' | 'updates'>,
  eventId: number,
): OutcomeMove | null {
  const own = outcomes.find((outcome) => outcome.eventId === eventId);
  if (own === undefined || own.caseId === null) {
    return null;
  }
  const others = outcomes.filter((outcome) => outcome.eventId !== eventId);
  const next = oncePerCase(others).find((outcome) => outcome.caseId === own.caseId);
  if (next === undefined) {
    return null;
  }

  const recordings = updates.filter((update) => update.kind === 'outcome_recorded');
  const hasRecording = recordings.some((update) => update.playerEventId === next.eventId);
  const lastOwn = recordings
    .filter((update) => update.playerEventId === eventId)
    .toSorted((first, second) => second.id - first.id)
    .at(0);
  const snapshotId = next.snapshotId === null ? own.snapshotId : null;
  const updateId = hasRecording ? null : (lastOwn?.id ?? null);
  return snapshotId === null && updateId === null
    ? null
    : { toOutcomeId: next.outcomeId, toEventId: next.eventId, snapshotId, updateId };
}
