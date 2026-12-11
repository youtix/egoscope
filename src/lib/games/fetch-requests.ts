// The requests of the fetch queue (module map §2.4, games; STA-40, STA-36): a need recorded
// on the unit of its scope, and a unit whose rows were refused put back to wait, with the
// games of its season requested when its rows wait for them. Internal to games, used by
// fetch-queue.ts.
import { sql } from 'drizzle-orm';

import { fetchQueueItems } from '@/lib/db';
import { getParams } from '@/lib/params';
import { now, toEpochMs } from '@/lib/time';
import { wakeAt } from '@/lib/wake-plan';

import { STATS_SOURCE } from './directory';
import { FETCH_TASK, putBack } from './fetch-lease';
import { only } from './ingest-teams';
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
 * Records the request, the unit of its scope raised to its level when one is pending
 * already, and pulls the wake plan to the unit's next attempt (STA-40, TRV-25); gives that
 * next attempt.
 */
export async function request(db: Database | Transaction, unit: UnitRequest): Promise<EpochMs> {
  const at = new Date(now());
  const rows = await db
    .insert(fetchQueueItems)
    .values({ ...unit, statsSource: STATS_SOURCE, nextAttemptAt: at, requestedAt: at })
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
      },
    })
    .returning({ nextAttemptAt: fetchQueueItems.nextAttemptAt });
  const nextAttemptAt = toEpochMs(only(rows).nextAttemptAt.getTime());
  await wakeAt(nextAttemptAt, FETCH_TASK);
  return nextAttemptAt;
}

/**
 * A unit whose rows were refused waits for the retry interval of the registry, the wake
 * plan pulled to it (STA-36, TRV-25); when its rows name teams not stored yet, or are lines
 * of a season whose games are not stored yet, the games of its season, which give them, are
 * requested at its level first (JOU-13, STA-08).
 */
export async function postpone(
  ctx: FetchQueueContext,
  unit: LeasedUnit,
  refused: Readonly<{ refusal: StoreRefusal; season: Season }>,
): Promise<void> {
  const { kind } = refused.refusal;
  if (kind === 'unknown_teams' || kind === 'games_not_stored') {
    await request(ctx.db, {
      kind: 'season_games',
      season: refused.season,
      gameId: null,
      isManualRefetch: false,
      priority: unit.priority,
    });
  }
  const nextAttemptAt = toEpochMs(now() + retryTiming(await getParams(ctx.db)).intervalMs);
  await putBack(ctx.db, unit, nextAttemptAt);
  await wakeAt(nextAttemptAt, FETCH_TASK);
}
