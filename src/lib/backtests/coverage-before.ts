// Whether a player's research type was covered at an instant in the past (module map,
// section 2.4). Apart from coverage.ts only to keep each file within the size limits.
import 'server-only';

import { and, eq, lt } from 'drizzle-orm';

import { backtestCoveragePeriods } from '@/lib/db';

import type { Database, Transaction } from '@/lib/db';
import type { EpochMs } from '@/lib/time';

/** A connection or the caller's transaction, to read through. */
type Reader = Database | Transaction;

/**
 * Whether a covered period of the player's type was recorded strictly before `instant`,
 * whatever its sheet version and its origin (import, merge or split): a period that an
 * empty result brought covers like any other (BKT-10), and a type withdrawn since still
 * reads covered. Lot 2 tracking reads it to decide whether a tracked case awaits a late
 * forecast, the type not being covered yet (SUI-10, CL-SUI-05).
 */
// eslint-disable-next-line unicorn/consistent-boolean-name -- the name is the contract that the tracking task builds on (ruling C-37 of 9 December); a name with `is` would break its calls.
export async function typeCoveredBefore(
  db: Reader,
  pair: Readonly<{ playerId: string; eventTypeId: string }>,
  instant: EpochMs,
): Promise<boolean> {
  const before = new Date(instant);
  const rows = await db
    .select({ id: backtestCoveragePeriods.id })
    .from(backtestCoveragePeriods)
    .where(
      and(
        eq(backtestCoveragePeriods.playerId, pair.playerId),
        eq(backtestCoveragePeriods.eventTypeId, pair.eventTypeId),
        lt(backtestCoveragePeriods.recordedAt, before),
      ),
    )
    .limit(1);
  return rows.length > 0;
}
