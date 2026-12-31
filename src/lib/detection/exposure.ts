// The exposure counts of the followed players (DET-57, JOU-03, CL-JOU-19): per player and
// per day of the owner's zone, the number of collected articles that cited him, numbers
// only, kept apart from the articles so that they survive their purge.
import 'server-only';

import { and, eq, gt, lt, lte, sql } from 'drizzle-orm';

import { exposureCounts } from '@/lib/db';
import { getParams } from '@/lib/params';
import { now, userDay } from '@/lib/time';

import type { Database, Transaction } from '@/lib/db';
import type { EpochMs, IsoDate } from '@/lib/time';

/** A connection or the caller's transaction, to read or write through. */
type Executor = Database | Transaction;

// The days an exposure count is kept: the largest value that `players.exposureWindowDays`
// allows (CL-JOU-19, CL-TRV-16, detection data model, design decision 10), so that every
// period the owner may choose finds all its days. The registry declares that bound as
// DAYS_PER_QUARTER, which `@/lib/params` does not export; a test ties the two.
const EXPOSURE_RETENTION_DAYS = 90;

/** The owner's day of the instant `at`, in `display.timeZone` (TRV-72). */
async function ownerToday(db: Executor, at: EpochMs): Promise<IsoDate> {
  const params = await getParams(db);
  return userDay(at, params.get('display.timeZone'));
}

/** The calendar date `days` days before `day`, as SQL computes it on a `date`. */
const daysBefore = (day: IsoDate, days: number) => sql`${day}::date - ${days}::integer`;

/**
 * Adds one article to the exposure count of each player of `playerIds` on the day `day`,
 * the article's first-collection day in the owner's zone (DET-57, CL-DET-14, CL-JOU-19),
 * in the caller's transaction. The prefilter calls it once per article, with the players
 * it recognizes in it for the first time, each once.
 */
export async function countExposure(
  tx: Transaction,
  playerIds: readonly string[],
  day: IsoDate,
): Promise<void> {
  await tx
    .insert(exposureCounts)
    .values(playerIds.map((playerId) => ({ playerId, countedOn: day, articleCount: 1 })))
    .onConflictDoUpdate({
      target: [exposureCounts.playerId, exposureCounts.countedOn],
      set: { articleCount: sql`${exposureCounts.articleCount} + excluded.article_count` },
    });
}

/**
 * The exposure indicator of the player `playerId` (DET-57, JOU-03, CL-JOU-19): the number
 * of collected articles that cited him over the `players.exposureWindowDays` days ending
 * today, the owner's day in `display.timeZone`, read from the counts alone, so that it
 * still counts the articles the purge deleted. One query besides the parameters.
 */
export async function exposure(db: Executor, playerId: string): Promise<number> {
  const params = await getParams(db);
  const today = userDay(now(), params.get('display.timeZone'));
  // The day before the first day of the period.
  const firstExcluded = daysBefore(today, params.get('players.exposureWindowDays'));
  const rows = await db
    .select({
      total: sql`coalesce(sum(${exposureCounts.articleCount}), 0)`.mapWith(Number),
    })
    .from(exposureCounts)
    .where(
      and(
        eq(exposureCounts.playerId, playerId),
        gt(exposureCounts.countedOn, firstExcluded),
        lte(exposureCounts.countedOn, today),
      ),
    );
  // One row, the sum of the period: 0 when it holds no count.
  return rows.reduce((total, row) => total + row.total, 0);
}

/**
 * Deletes the exposure counts more than 90 days old, the owner's day of `at` aside, the largest
 * period the indicator may be set to (CL-JOU-19, CL-TRV-16): the daily purge's step for
 * detection's counts, which gives the instant of its pass. Gives the number of daily counts
 * deleted.
 */
export async function purgeExpiredExposure(db: Executor, at: EpochMs): Promise<number> {
  const oldestKept = daysBefore(await ownerToday(db, at), EXPOSURE_RETENTION_DAYS);
  const deleted = await db
    .delete(exposureCounts)
    .where(lt(exposureCounts.countedOn, oldestKept))
    .returning({ id: exposureCounts.id });
  return deleted.length;
}
