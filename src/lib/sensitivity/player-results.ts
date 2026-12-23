// What a recalculation writes for one player from his evaluation (IMP-18, SEN-36,
// CL-IMP-17): his cases and the precedence of each of his historical events, with the
// cause of the job. Internal to the module: the job units pass it to the case store.

import type { PlayerCaseResults } from './case-store';
import type { RecalculationCause } from './recalculate';
import type { PlayerEvaluation } from '@/lib/stats-engine';

/**
 * The results of `playerId` that the case store writes (IMP-18, SEN-36, CL-IMP-17): the
 * cases of `evaluation` and the precedence its cases were decided with for each of his
 * historical events, so that each recalculation writes the class from the stored data,
 * never from the stored column, with the `cause` of the job, which each history entry
 * carries (CL-SEN-17).
 */
export function playerResultsOf(
  playerId: string,
  evaluation: PlayerEvaluation,
  cause: RecalculationCause,
): PlayerCaseResults {
  return { playerId, cases: evaluation.cases, precedences: evaluation.precedences, cause };
}
