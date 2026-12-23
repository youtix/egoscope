// The requests of the fetch queue (module map §2.4, games; STA-40, STA-36): a need recorded
// on the unit of its scope, a unit whose rows were refused, or whose lines wait for their
// season's games, put back to wait, with the games of its season requested when its rows
// wait for them, and the lines of a season whose schedule the source does not publish
// dropped. Internal to games, used by fetch-queue.ts.
import { and, eq, sql } from 'drizzle-orm';

import { fetchQueueItems } from '@/lib/db';
import { getParams } from '@/lib/params';
import { now, toEpochMs } from '@/lib/time';
import { wakeAt } from '@/lib/wake-plan';

import { STATS_SOURCE } from './directory';
import { FETCH_TASK, putBack } from './fetch-lease';
import { LAST_RESERVED_LEVEL, storedVersion } from './fetch-read';
import { retryTiming } from './outage';

import type { StoreRefusal } from './fetch-ingest';
import type { FetchQueueContext, LeasedUnit } from './fetch-lease';
import type { NewFetchQueueItemRow } from './types';
import type { Database, Transaction } from '@/lib/db';
import type { Season } from '@/lib/stats-source';
import type { EpochMs } from '@/lib/time';

/** The columns of a unit's scope and its level. */
type UnitRequest = Pick<
  NewFetchQueueItemRow,
  'kind' | 'season' | 'gameId' | 'isManualRefetch' | 'priority'
>;

/**
 * Records the requests in one statement, whatever their number: the unit of each scope,
 * raised to its level when one is pending already, then pulls the wake plan once, to the
 * earliest next attempt of those units (STA-40, TRV-25); gives that earliest next attempt.
 * A unit raised from a later level to level 1 or 2, which may use the reserve of the quota,
 * is due at once when it waits for no setback, as a unit that the quota guard deferred
 * before the reserve waits (STA-39, CL-STA-15); a unit that waits after an outage or for a
 * quota answer of the source keeps its next attempt (STA-36). Their scopes are distinct,
 * since one statement updates a unit once.
 */
export async function request(
  db: Database | Transaction,
  units: readonly [UnitRequest, ...UnitRequest[]],
): Promise<EpochMs> {
  const at = new Date(now());
  const rows = await db
    .insert(fetchQueueItems)
    .values(
      units.map((unit) => ({
        ...unit,
        statsSource: STATS_SOURCE,
        nextAttemptAt: at,
        requestedAt: at,
      })),
    )
    .onConflictDoUpdate({
      target: [
        fetchQueueItems.statsSource,
        fetchQueueItems.kind,
        fetchQueueItems.season,
        fetchQueueItems.gameId,
        fetchQueueItems.isManualRefetch,
      ],
      set: {
        priority: sql`least(${fetchQueueItems.priority}, excluded.priority)`,
        requestedAt: sql`greatest(${fetchQueueItems.requestedAt}, excluded.requested_at)`,
        nextAttemptAt: sql`case when ${fetchQueueItems.waitReason} is null
          and ${fetchQueueItems.priority} > ${LAST_RESERVED_LEVEL}
          and excluded.priority <= ${LAST_RESERVED_LEVEL}
          then least(${fetchQueueItems.nextAttemptAt}, excluded.next_attempt_at)
          else ${fetchQueueItems.nextAttemptAt} end`,
      },
    })
    .returning({ nextAttemptAt: fetchQueueItems.nextAttemptAt });
  const earliest = toEpochMs(Math.min(...rows.map((row) => row.nextAttemptAt.getTime())));
  await wakeAt(earliest, FETCH_TASK);
  return earliest;
}

/**
 * A unit whose rows were refused, or whose lines wait for their season's games, waits for
 * the retry interval of the registry, the wake plan pulled to it (STA-36, TRV-25); when its
 * rows name teams not stored yet, or are lines of a season whose games are not stored yet,
 * the games of its season, which give them, are requested at its level first (JOU-13,
 * STA-08).
 */
export async function postpone(
  ctx: FetchQueueContext,
  unit: LeasedUnit,
  refused: Readonly<{
    refusal: StoreRefusal | Readonly<{ kind: 'games_not_stored' }>;
    season: Season;
  }>,
): Promise<void> {
  const { kind } = refused.refusal;
  if (kind === 'unknown_teams' || kind === 'games_not_stored') {
    await request(ctx.db, [
      {
        kind: 'season_games',
        season: refused.season,
        gameId: null,
        isManualRefetch: false,
        priority: unit.priority,
      },
    ]);
  }
  const nextAttemptAt = toEpochMs(now() + retryTiming(await getParams(ctx.db)).intervalMs);
  await putBack(ctx.db, unit, nextAttemptAt);
  await wakeAt(nextAttemptAt, FETCH_TASK);
}

/**
 * Drops the box-score units of `season` once its schedule was answered as not published while
 * none of it is stored: a past season's missing file is data, and a coming season's file
 * not published yet is the off-season state (CL-STA-15, CL-STA-30), so no line of it can
 * find its game, and a unit that waited for those games would request them again at every
 * retry, a file request and a download each time, against the quota (STA-08, STA-39). A
 * later need of those lines is a request of its own. A schedule stored once keeps its lines.
 */
export async function dropLinesWithoutGames(db: Database, season: Season): Promise<void> {
  if ((await storedVersion(db, 'season_games', season)) !== undefined) {
    return;
  }
  await db
    .delete(fetchQueueItems)
    .where(and(eq(fetchQueueItems.kind, 'season_box_scores'), eq(fetchQueueItems.season, season)));
}
