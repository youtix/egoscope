// The recalculation task (module map §4 `recalculation`, §1.10 "Regrouping reactions"):
// the handler of the scheduled and on-demand runs that works the recalculation jobs, and the
// reactions that run inside it when a regrouping empties a case.
import { isLotActive } from '@/lib/navigation';
import { processRecalculationJobs } from '@/lib/sensitivity';

import type { Lot } from '@/lib/env';
import type { ChunkOutcome, TaskContext } from '@/lib/scheduler';
import type { RegroupingReactions } from '@/lib/sensitivity';

const SUCCEEDED: ChunkOutcome = { kind: 'done', result: 'succeeded' };
const FAILED: ChunkOutcome = { kind: 'done', result: 'failed' };

const LOT_2: Lot = 2;

// The regrouping reaction list of module map 1.10 (CL-SUI-16): one slot per Lot 2 module,
// which the task that module names fills with one import and one entry, with its test. The
// list runs inside `processRecalculationJobs`, before a case emptied by a regrouping is
// deleted, while the emptied case and its gap are still readable.
//
// The slot of `notifications` (`moveCaseReferences(fromCaseId, intoCaseId)`) moves the
// emptied case's result fact to the surviving case.
//
// The slot of `tracking` (`moveCaseReferences(fromCaseId, intoCaseId)`) records a
// regrouping exit and moves the decisions of the emptied case.
const LOT_2_REACTIONS: readonly RegroupingReactions[] = [];

/**
 * The reactions that a recalculation runs on a regrouping (module map §1.10, CL-SUI-16):
 * `lot2` while the build serves Lot 2, none otherwise, so that Lot 1 reacts to nothing. The
 * parameter lets a test prove the gate while the slots are empty.
 */
export function regroupingReactions(
  lot2: readonly RegroupingReactions[] = LOT_2_REACTIONS,
): readonly RegroupingReactions[] {
  return isLotActive(LOT_2) ? lot2 : [];
}

/**
 * Runs one chunk of the recalculation task (CL-SEN-16, SEN-34, SEN-36, TRV-30; module map
 * §1.10 and §4 `recalculation`): works the recalculation jobs with the regrouping reactions
 * of the build, within the run's budget. A call that leaves a job answers `more` with the
 * runner's own cursor; one that leaves none, `succeeded`. A statistics source that is not
 * configured, or a failed reaction, ends the run as failed: its unit was rolled back, the job
 * is still there, so its due instant keeps the task due and the next pass does the same unit
 * again.
 */
export async function runRecalculation(context: TaskContext): Promise<ChunkOutcome> {
  const progress = await processRecalculationJobs(context, regroupingReactions());
  if (!progress.ok) {
    return FAILED;
  }
  return progress.value.kind === 'more'
    ? { kind: 'more', cursor: progress.value.cursor }
    : SUCCEEDED;
}
