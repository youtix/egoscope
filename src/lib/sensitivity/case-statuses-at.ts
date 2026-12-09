// The status that a pair's historical cases had at an instant in the past (module map,
// section 2.4), read from the history rows as they are stored. Apart from case-queries.ts
// only to keep each file within the size limits.
import { and, asc, desc, eq, lt } from 'drizzle-orm';

import { caseHistoryEntries, cases } from '@/lib/db';

import type { CaseStatusReason } from './calculation-values';
import type { CaseStatus } from './case-queries';
import type { Database, Transaction } from '@/lib/db';
import type { EpochMs } from '@/lib/time';

type Reader = Database | Transaction;

/** A historical case of a pair with its status at an instant, null when no history entry precedes it. */
export type HistoricalCaseStatusAt = Readonly<{
  caseId: number;
  status: CaseStatus | null;
  statusReason: CaseStatusReason | null;
}>;

/**
 * The historical cases of a player's type that existed strictly before `instant`, by
 * case identifier, each with the status and the reason of its last history entry
 * recorded strictly before `instant` (of two entries at one instant, the later written
 * wins), or null for both when none precedes it: the case's own current row is never
 * read, and a tracked case is left out whatever its past. Lot 2 tracking reads it to
 * decide whether a tracked case awaits a late forecast, the pair's historical data not
 * being available yet (SUI-10, CL-SUI-05).
 */
export async function historicalCaseStatusesAt(
  db: Reader,
  pair: Readonly<{ playerId: string; eventTypeId: string }>,
  instant: EpochMs,
): Promise<readonly HistoricalCaseStatusAt[]> {
  const before = new Date(instant);
  const rows = await db
    .selectDistinctOn([cases.id], {
      caseId: cases.id,
      status: caseHistoryEntries.status,
      statusReason: caseHistoryEntries.statusReason,
    })
    .from(cases)
    .leftJoin(
      caseHistoryEntries,
      and(eq(caseHistoryEntries.caseId, cases.id), lt(caseHistoryEntries.recordedAt, before)),
    )
    .where(
      and(
        eq(cases.playerId, pair.playerId),
        eq(cases.eventTypeId, pair.eventTypeId),
        eq(cases.origin, 'historical'),
        lt(cases.createdAt, before),
      ),
    )
    .orderBy(asc(cases.id), desc(caseHistoryEntries.recordedAt), desc(caseHistoryEntries.id));
  return rows;
}
