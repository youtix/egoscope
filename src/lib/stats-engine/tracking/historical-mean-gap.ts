// The current mean gap of the valid historical cases of a row of the validation table (SUI-24,
// CL-SUI-02, CL-STA-09), set beside the values of its tracked cases: every historical case for
// the overall row, those of its type, its player or both for the other rows, and none for a
// sub-row, since no forecast was frozen for a historical case. The cases are summed in the order
// of their measured games' scheduled starts, then of their identifiers, so that the same cases
// give the same bits in any order.

import { compareCasesInFixedOrder } from '../profiles/verdict';
import { gapSummary } from './assessment';
import { isInRow } from './table-rows';

import type { CaseId, EpochMs, EventTypeId, PlayerId } from '../types';
import type { GapSummary } from './assessment';
import type { RowMember, ValidationRowPlace } from './table-rows';

/** A valid historical case, with its measured game's scheduled start (SUI-24, CL-SUI-02). */
export type TableHistoricalCase = Readonly<{
  caseId: CaseId;
  playerId: PlayerId;
  eventTypeId: EventTypeId;
  measuredGameScheduledStartAt: EpochMs;
  normalizedGap: number;
}>;

/** A valid historical case as a member of the rows of the table: it has no sub-row (CL-SUI-02). */
export type HistoricalMember = TableHistoricalCase & RowMember;

/**
 * Makes the valid historical cases members of the rows of the validation table (SUI-24,
 * CL-SUI-02, CL-STA-09), with no sub-row, in the order of their measured games' scheduled
 * starts, then of their identifiers: sorted once for the whole table, they sum in that order in
 * every row.
 */
export function historicalMembers(cases: readonly TableHistoricalCase[]): HistoricalMember[] {
  return cases.toSorted(compareCasesInFixedOrder).map((item) => ({ ...item, overallSubrow: null }));
}

/**
 * Computes the current mean gap of the valid historical cases of a row (SUI-24, CL-SUI-02,
 * CL-STA-09): the gap summary of the members that `isInRow` places in it, summed in the order
 * that `historicalMembers` gives them; null when the row holds none.
 */
export function currentHistoricalMeanGap(
  place: ValidationRowPlace,
  members: readonly HistoricalMember[],
): GapSummary | null {
  return gapSummary(
    members.filter((member) => isInRow(place, member)).map(({ normalizedGap }) => normalizedGap),
  );
}
