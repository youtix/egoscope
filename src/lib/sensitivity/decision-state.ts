// The state that the manual decisions of a case leave (SEN-17, CL-SEN-12), and the decision
// that a case can take: the operations of manual-decisions.ts judge it, and the detail of a
// case (case-detail.ts) gives it, so that the two cannot disagree. Internal to the module.
import { and, desc, eq } from 'drizzle-orm';

import { caseManualDecisions } from '@/lib/db';

import type { CaseRow, NewCaseManualDecisionRow } from './types';
import type { Database, Transaction } from '@/lib/db';

/** The two decisions of the owner on a case (SEN-17). */
export type DecisionKind = NewCaseManualDecisionRow['kind'];

// The state each decision applies to, the one it leaves, and the journal entry it writes.
export const DECISIONS = {
  exclude: { from: 'measured', to: 'excluded', messageKey: 'case_excluded' },
  reinstate: { from: 'excluded', to: 'measured', messageKey: 'case_reinstated' },
} as const satisfies Readonly<Record<DecisionKind, unknown>>;

/** The measured game of `row` when SEN-17 decides on its state, measured or excluded, or null. */
export function decidedGameOf(row: CaseRow): number | null {
  return row.status === 'measured' || row.status === 'excluded' ? row.measuredGameId : null;
}

/**
 * The state that the latest decision on case `caseId` at game `gameId` gives it, which
 * prevails over the automatic criteria, even before the recalculation it recorded has run;
 * none when no decision was made on that game (SEN-17, CL-SEN-12). The decisions are
 * appended under the case's row lock, so their identity orders them, whatever the clock
 * read when each was made.
 */
export async function stateOfLatestDecision(
  db: Database | Transaction,
  caseId: number,
  gameId: number,
): Promise<CaseRow['status'] | null> {
  const [latest] = await db
    .select({ kind: caseManualDecisions.kind })
    .from(caseManualDecisions)
    .where(
      and(eq(caseManualDecisions.caseId, caseId), eq(caseManualDecisions.measuredGameId, gameId)),
    )
    .orderBy(desc(caseManualDecisions.id))
    .limit(1);
  return latest === undefined ? null : DECISIONS[latest.kind].to;
}

/**
 * The decision that case `row` can take now, or null when it can take none: a case neither
 * measured nor excluded, or without a game. Its state is the one that the latest decision on
 * its measured game leaves, or its stored status without one, so that a decision made and
 * not yet recalculated already counts (SEN-17, CL-SEN-12).
 */
export async function possibleDecisionOf(
  db: Database | Transaction,
  row: CaseRow,
): Promise<DecisionKind | null> {
  const gameId = decidedGameOf(row);
  if (gameId === null) {
    return null;
  }
  const state = (await stateOfLatestDecision(db, row.id, gameId)) ?? row.status;
  return state === DECISIONS.exclude.from ? 'exclude' : 'reinstate';
}
