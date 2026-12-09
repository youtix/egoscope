// The fetch queue of the game statistics (module map §2.4, games): one pending unit per
// scope, read in STA-40 order within the run's budget, every call under quota (STA-39),
// every read conditional on the stored version (STA-42), and each unit resumable by the
// next run once its lease lapses (TRV-30). Its parts sit beside it: fetch-lease.ts leases
// the units, fetch-read.ts reads one, and fetch-store.ts stores its answer in one
// transaction with the derivations and hooks its changes call for (fetch-ingest.ts,
// fetch-derive.ts, fetch-changes.ts);
// outage.ts settles the setbacks.
import { asc, inArray, sql } from 'drizzle-orm';

import { fetchQueueItems } from '@/lib/db';
import { getParams } from '@/lib/params';
import { err, ok } from '@/lib/result';
import { now, toEpochMs, toIsoDate } from '@/lib/time';
import { wakeAt } from '@/lib/wake-plan';

import { STATS_SOURCE } from './directory';
import {
  currentSeason,
  deleteUnit,
  FETCH_TASK,
  leaseNext,
  putBack,
  READ_KINDS,
} from './fetch-lease';
import { readUnit, storedVersion } from './fetch-read';
import { finishUnit, storeAnswer } from './fetch-store';
import { only } from './ingest-teams';
import { retryTiming, settleUnit } from './outage';
import { seasonSpans } from './queries';

import type { StoreRefusal } from './fetch-ingest';
import type { FetchQueueContext, LeasedUnit } from './fetch-lease';
import type { UnitReading } from './fetch-read';
import type { Finished } from './fetch-store';
import type { FileFacts, Settled } from './outage';
import type { FetchQueueHooks, NewFetchQueueItemRow } from './types';
import type { Database, Transaction } from '@/lib/db';
import type { Result } from '@/lib/result';
import type { GameId } from '@/lib/stats-engine';
import type { Season } from '@/lib/stats-source';
import type { EpochMs } from '@/lib/time';

/** A level of STA-40, 1 the most urgent; levels 1 and 2 may use the reserve of the quota (STA-39). */
export type FetchPriority = 1 | 2 | 3 | 4 | 5;

/**
 * The scope of a unit, of which the queue holds one pending unit (STA-40): a file of one
 * season, the box scores of one game for a manual refetch (STA-44), or the current
 * season's player file; a manual refetch requests consolidated data again (STA-33).
 */
export type FetchScope =
  | Readonly<{
      kind: 'season_games' | 'season_box_scores' | 'season_players';
      season: Season;
      isManualRefetch: boolean;
    }>
  | Readonly<{ kind: 'season_box_scores'; season: Season; gameId: GameId; isManualRefetch: true }>
  | Readonly<{ kind: 'player_records'; isManualRefetch: boolean }>;

/** A need of the fetch queue: its scope and its level (STA-40). */
export type FetchNeed = FetchScope & Readonly<{ priority: FetchPriority }>;

/** What a run did: the units it settled, and whether it left no unit due. */
export type FetchQueueRun = Readonly<{ processed: number; drained: boolean }>;

/** What one step of a run did: it settled a unit, or found none due. */
type StepDone = 'settled' | 'drained';

/** What a unit's reads gave that is stored: its answers, or no player to ask. */
type ToStore = Exclude<UnitReading, Readonly<{ kind: 'setback' }>>;

/** The columns of a unit's scope and its level. */
type UnitRequest = Pick<
  NewFetchQueueItemRow,
  'kind' | 'season' | 'gameId' | 'isManualRefetch' | 'priority'
>;

/**
 * Records the request, the unit of its scope raised to its level when one is pending
 * already, and pulls the wake plan to the unit's next attempt (STA-40, TRV-25).
 */
async function request(db: Database | Transaction, unit: UnitRequest): Promise<EpochMs> {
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
 * Adds a need to the fetch queue (STA-40): one pending unit per scope, whose level a more
 * urgent need raises instead of adding another, a need recorded while the unit is read
 * keeping it after that read; pulls the wake plan to the unit's next attempt, which a
 * unit waiting after a setback keeps: a new need never brings a retry forward (STA-36).
 * Gives that next attempt.
 */
export async function enqueue(db: Database | Transaction, need: FetchNeed): Promise<EpochMs> {
  return request(db, {
    kind: need.kind,
    season: need.kind === 'player_records' ? null : need.season,
    gameId: 'gameId' in need ? need.gameId : null,
    isManualRefetch: need.isManualRefetch,
    priority: need.priority,
  });
}

/**
 * The instant at which the earliest unit of the queue is due, or null when none is
 * pending: a unit is due at its next attempt, and a unit that a run holds when its lease
 * lapses, so that a run that died is resumed (TRV-30, module map §1.9).
 */
export async function nextDueAt(db: Database): Promise<EpochMs | null> {
  const dueAt = sql`greatest(${fetchQueueItems.nextAttemptAt}, ${fetchQueueItems.leaseExpiresAt})`;
  const [earliest] = await db
    .select({ at: dueAt.mapWith(fetchQueueItems.nextAttemptAt) })
    .from(fetchQueueItems)
    .where(inArray(fetchQueueItems.kind, READ_KINDS))
    .orderBy(asc(dueAt))
    .limit(1);
  return earliest === undefined ? null : toEpochMs(earliest.at.getTime());
}

/** Records in the wake plan the instant at which a unit waits, if it waits (TRV-25). */
async function wakeFor(settled: Settled | Finished): Promise<void> {
  if (settled.kind !== 'done') {
    await wakeAt(settled.nextAttemptAt, FETCH_TASK);
  }
}

/**
 * Settles a unit that met a setback (CL-STA-15, CL-STA-30), from what tells a file that
 * the source does not publish yet from a fault: whether it ever answered the file, the day
 * of the season's first game, and the daily update's cut-off.
 */
async function settle(
  ctx: FetchQueueContext,
  unit: LeasedUnit,
  reading: Extract<UnitReading, Readonly<{ kind: 'setback' }>> & Readonly<{ current: Season }>,
): Promise<void> {
  const params = await getParams(ctx.db);
  const spans = await seasonSpans(ctx.db);
  const span = spans.find(({ season }) => season === reading.season);
  const file: FileFacts = {
    resource: unit.kind,
    season: reading.season,
    currentSeason: reading.current,
    wasPublished: (await storedVersion(ctx.db, unit.kind, reading.season)) !== undefined,
    firstGameDay: span === undefined ? null : toIsoDate(span.firstGameOn),
    cutoff: params.get('scheduler.statsUpdateCutoff'),
    timeZone: params.get('display.timeZone'),
  };
  await wakeFor(await settleUnit(ctx.db, { unit, answer: reading.answer, file }));
}

/**
 * A unit whose rows were refused waits for the retry interval, the wake plan pulled to it
 * (STA-36, TRV-25); when its rows name teams not stored yet, the games of its season, which
 * give them, are requested at its level first (JOU-13). Internal to games, exported for
 * its tests.
 */
export async function postpone(
  ctx: FetchQueueContext,
  unit: LeasedUnit,
  refused: Readonly<{ refusal: StoreRefusal; season: Season }>,
): Promise<void> {
  if (refused.refusal.kind === 'unknown_teams') {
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

/** Stores what the unit read; a hook's failure leaves it due at once and is the run's answer. */
async function store<E>(
  ctx: FetchQueueContext,
  unit: LeasedUnit,
  { reading, hooks }: Readonly<{ reading: ToStore; hooks: FetchQueueHooks<E> }>,
): Promise<Result<StepDone, E>> {
  if (reading.kind === 'nothing_to_read') {
    const readAt = reading.readAt;
    await wakeFor(await ctx.db.transaction(async (tx) => finishUnit(tx, { unit, readAt })));
    return ok('settled');
  }
  const stored = await storeAnswer(ctx, { unit, answer: reading.answer }, hooks);
  if (stored.ok) {
    await wakeFor(stored.value);
    return ok('settled');
  }
  if (stored.error.kind === 'refused') {
    await postpone(ctx, unit, { refusal: stored.error.refusal, season: reading.answer.season });
    return ok('settled');
  }
  const at = now();
  await putBack(ctx.db, unit, at);
  await wakeAt(at, FETCH_TASK);
  return err(stored.error.error);
}

/**
 * Leases the next due unit and settles it: a season earlier than the source's first
 * covered one is deleted without a call (CL-STA-22), a setback is settled by outage.ts,
 * and an answer is stored.
 */
async function step<E>(
  ctx: FetchQueueContext,
  hooks: FetchQueueHooks<E>,
): Promise<Result<StepDone, E>> {
  const at = now();
  const current = await currentSeason(ctx.db, at);
  const unit = await leaseNext(ctx.db, at, current);
  if (unit === undefined) {
    return ok('drained');
  }
  if (unit.season !== null && unit.season < ctx.source.firstCoveredSeason()) {
    await ctx.db.transaction(async (tx) => deleteUnit(tx, unit));
    return ok('settled');
  }
  const reading = await readUnit(ctx, { unit, currentSeason: current });
  if (reading.kind === 'setback') {
    await settle(ctx, unit, { ...reading, current });
    return ok('settled');
  }
  return store(ctx, unit, { reading, hooks });
}

/**
 * Drains the fetch queue within the run's budget (STA-39, STA-40, STA-42, TRV-30): leases
 * each due unit in STA-40 order, a unit whose lease lapsed taken over from its cursor,
 * reads it under quota with the version stored, and stores its rows, the hooks their
 * changes call for and its deletion in one transaction; stops at the deadline, at the
 * signal, or once no unit is due. A hook's failure is the answer, its unit rolled back.
 */
export async function processFetchQueue<E>(
  ctx: FetchQueueContext,
  hooks: FetchQueueHooks<E>,
): Promise<Result<FetchQueueRun, E>> {
  let processed = 0;
  while (!ctx.signal.aborted && now() < ctx.deadline) {
    const done = await step(ctx, hooks);
    if (!done.ok) {
      return done;
    }
    if (done.value === 'drained') {
      return ok({ processed, drained: true });
    }
    processed += 1;
  }
  return ok({ processed, drained: false });
}
