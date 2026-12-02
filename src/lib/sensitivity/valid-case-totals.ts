// The total of valid cases of many players at once (JOU-28, CL-JOU-23): the read that the
// list of followed players makes for the players of its page, in one query.
import 'server-only';

import { and, eq, inArray, sum } from 'drizzle-orm';

import { sensitivityProfiles } from '@/lib/db';

import type { Database, Transaction } from '@/lib/db';

/** A connection or the caller's transaction, to read through. */
type Reader = Database | Transaction;

// The view whose valid cases the list totals: every case, of either origin (SEN-21).
const DEFAULT_VIEW = 'all_cases';
const NO_CASE = 0;

/**
 * The total of valid cases of each player of `playerIds` (JOU-28, CL-JOU-23), in one
 * query: the valid cases of his profiles of the default view, every type included, those
 * derived from the calendar among them; 0 for a player without a profile, or unknown.
 */
export async function validCaseTotals(
  db: Reader,
  playerIds: readonly string[],
): Promise<ReadonlyMap<string, number>> {
  const rows = await db
    .select({
      playerId: sensitivityProfiles.playerId,
      total: sum(sensitivityProfiles.validCount).mapWith(Number),
    })
    .from(sensitivityProfiles)
    .where(
      and(
        eq(sensitivityProfiles.view, DEFAULT_VIEW),
        inArray(sensitivityProfiles.playerId, [...playerIds]),
      ),
    )
    .groupBy(sensitivityProfiles.playerId);
  const totals = new Map(rows.map(({ playerId, total }) => [playerId, total]));
  return new Map(playerIds.map((id) => [id, totals.get(id) ?? NO_CASE]));
}
