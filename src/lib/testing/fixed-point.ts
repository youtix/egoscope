// The guard of the seeds (issue #993): what every followed player's screens show, and the
// scheduled tasks run until none is due, so that the tests fixed-point*.test.ts prove that no
// pass changes what a seed wrote about a mapped player. Internal to the module.
import { asc } from 'drizzle-orm';

import { followedPlayers, taskRuns } from '@/lib/db';
import { eventsOfPlayer, getEvent } from '@/lib/events';
import {
  establishedMappings,
  fetchProgress,
  indicators,
  nextGame,
  seasonBaseline,
  teamHistory,
} from '@/lib/games';
import { get } from '@/lib/players';
import { computeWakePlan, execute } from '@/lib/scheduler';
import {
  getCase,
  getProfile,
  getTrend,
  listCases,
  listProfiles,
  paramsInForce,
  requestFullRecalculation,
  reviewFlags,
  verdictHistory,
} from '@/lib/sensitivity';
import { registry } from '@/lib/tasks';
import { now } from '@/lib/time';

import { COVERED_SEASONS } from './settled-statistics';

import type { Database } from '@/lib/db';
import type { Lot } from '@/lib/env';
import type { Registry } from '@/lib/scheduler';
import type { SeasonBaseline } from '@/lib/stats-engine';
import type { EpochMs } from '@/lib/time';

const VIEWS = ['all_cases', 'historical_only', 'tracked_only'] as const;

// What a pass writes again without changing what a screen shows.
/** The instants of a calculation, of a read and of a link check: when, not what. */
const INSTANTS = ['computedAt', 'linkCheckedAt'];
/** The snapshot of the parameters that a calculation used: a pass may take a new one of the same values. */
const SNAPSHOT = ['parameterSnapshotId'];
/** The version of a row, which every write of it raises, a write of the same values included. */
const VERSION = ['rowVersion'];
const DROPPED: ReadonlySet<string> = new Set([...INSTANTS, ...SNAPSHOT, ...VERSION]);

/** `value` without the keys that `isDropped` picks, at any depth, a map as the list of its entries. */
export function pruned(value: unknown, isDropped: (key: string) => boolean): unknown {
  if (Array.isArray(value) || value instanceof Map) {
    return Array.from(value, (item: unknown) => pruned(item, isDropped));
  }
  if (typeof value !== 'object' || value === null || value instanceof Date) {
    return value;
  }
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !isDropped(key))
      .map(([key, item]) => [key, pruned(item, isDropped)]),
  );
}

/** What `value` shows on a screen: all but the entries that `DROPPED` names. */
const shown = (value: unknown): unknown => pruned(value, (key) => DROPPED.has(key));

/** What the statistics of the player show at `at`: his team history, indicators, season baselines of both phases and next game. */
async function statisticsOf(
  db: Database,
  { id: playerId, currentTeamId }: Readonly<{ id: string; currentTeamId: number | null }>,
  at: EpochMs,
) {
  const params = await paramsInForce(db);
  const phases = [
    { regularSeasonAt: at },
    ...(currentTeamId === null ? [] : [{ postseasonTeamId: currentTeamId }]),
  ];
  const baselines: SeasonBaseline[] = [];
  for (const season of COVERED_SEASONS) {
    for (const phase of phases) {
      baselines.push(await seasonBaseline(db, { playerId, season, phase }, params));
    }
  }
  return {
    teams: await teamHistory(db, playerId),
    indicators: await indicators(db, playerId),
    baselines,
    nextGame: await nextGame(db, playerId, at),
  };
}

/** What the profile and the trend of one type show of the player: each view, with its verdict history. */
async function calculationsOf(
  db: Database,
  key: Readonly<{ playerId: string; eventTypeId: string }>,
) {
  const views: unknown[] = [];
  for (const view of VIEWS) {
    const profile = await getProfile(db, { ...key, view });
    const trend = await getTrend(db, { eventTypeId: key.eventTypeId, view });
    views.push({
      view,
      profile,
      changes: profile === null ? [] : await verdictHistory(db, { profileId: profile.id }),
      trend,
      trendChanges: trend === null ? [] : await verdictHistory(db, { trendId: trend.id }),
    });
  }
  return views;
}

/** The player's cases of one type by status, and each of them as its own screen shows it. */
async function casesOf(db: Database, key: Readonly<{ playerId: string; eventTypeId: string }>) {
  const byStatus = await listCases(db, key);
  const { measured, excluded, notMeasurable, awaitingGame } = byStatus;
  const lines = [...measured, ...excluded, ...notMeasurable, ...awaitingGame];
  const details: unknown[] = [];
  for (const { id } of lines) {
    details.push(await getCase(db, id));
  }
  return { byStatus, details };
}

/** What the screens show of one player. */
async function readsOfPlayer(
  db: Database,
  row: Readonly<{ id: string; currentTeamId: number | null }>,
  at: EpochMs,
) {
  const { id: playerId } = row;
  const events = await eventsOfPlayer(db, playerId);
  const sheets: unknown[] = [];
  for (const { playerEventId } of events) {
    sheets.push(await getEvent(db, playerEventId));
  }
  const listing = await listProfiles(db, { playerId });
  const ofTypes = [...events, ...listing.profiles];
  const typeIds = new Set(ofTypes.map(({ eventTypeId }) => eventTypeId));
  const types: unknown[] = [];
  for (const eventTypeId of typeIds) {
    const key = { playerId, eventTypeId };
    const calculations = await calculationsOf(db, key);
    types.push({ eventTypeId, cases: await casesOf(db, key), calculations });
  }
  const statistics = await statisticsOf(db, row, at);
  return { player: await get(db, playerId), statistics, events, sheets, listing, types };
}

/** What the screens show by the name of a player, one item for each player of that name, and of the review flags. */
export type PlayerReads = ReadonlyMap<string, readonly unknown[]>;

/**
 * What the screens show of every followed player, by his name (issue #993), through the
 * reads that the screens use: the player with his current team; his team history,
 * indicators, season baselines and next game; his events; his profiles, the trends of
 * their types, their verdict histories and his cases; and the review flags. Leaves out
 * only what `DROPPED` names, which says why.
 */
export async function readsOf(db: Database): Promise<PlayerReads> {
  const at = now();
  const players = await db
    .select({
      id: followedPlayers.id,
      name: followedPlayers.displayName,
      currentTeamId: followedPlayers.currentTeamId,
    })
    .from(followedPlayers)
    .orderBy(asc(followedPlayers.displayName), asc(followedPlayers.id));
  const reads = new Map<string, readonly unknown[]>([
    ['review flags', [shown(await reviewFlags(db))]],
  ]);
  for (const { name, ...row } of players) {
    const homonyms = reads.get(name) ?? [];
    reads.set(name, [...homonyms, shown(await readsOfPlayer(db, row, at))]);
  }
  return reads;
}

/** The most passes that `settle` runs before it fails: a seed that never settles is no fixed point. */
const MOST_PASSES = 20;

/** Runs passes of `tasks` until none of them is due, and fails past `MOST_PASSES`. */
export async function runDueTasks(db: Database, tasks: Registry): Promise<void> {
  for (let pass = 0; pass < MOST_PASSES; pass += 1) {
    const at = now();
    const { entries } = await computeWakePlan(db, tasks, at);
    if (entries.every(({ dueAt }) => dueAt > at)) {
      return;
    }
    await execute(db, tasks);
  }
  throw new Error(`A task is still due after ${String(MOST_PASSES)} passes.`);
}

/** Whether the installation read and the career of every mapped player are finished (STA-41): no later update asks for one of their seasons. */
async function isHistoryRead(db: Database): Promise<boolean> {
  const mappings = await establishedMappings(db);
  const reads = [await fetchProgress(db)];
  for (const playerId of mappings.keys()) {
    reads.push(await fetchProgress(db, playerId));
  }
  return reads.every((read) => read.ok && read.value.isFinished);
}

/**
 * Runs the daily statistics update that the application registers, on demand (TRV-33), with
 * the tasks chained to it, until the whole history is read: one run asks for the
 * installation read and a later one for the careers (STA-42, CL-STA-29). Fails when it is
 * not read after `MOST_PASSES` runs.
 */
async function runStatisticsUpdates(db: Database, tasks: Registry): Promise<void> {
  for (let run = 0; run < MOST_PASSES; run += 1) {
    // The row of `requestRun`, which also starts a pass after a response: there is none here.
    await db
      .insert(taskRuns)
      .values({ taskKey: 'statistics-update', trigger: 'on_demand', dueAt: new Date(now()) });
    await runDueTasks(db, tasks);
    if (await isHistoryRead(db)) {
      return;
    }
  }
  throw new Error(`A season is still to read after ${String(MOST_PASSES)} updates.`);
}

/**
 * Runs every registered task of `lot` as the scheduler does, the daily statistics update
 * first, until none is due (TRV-25, TRV-26), then again after a full recalculation is asked,
 * as a change of a parameter asks it: what the passes that any journey starts do to a
 * seeded database.
 */
export async function settle(db: Database, lot: Lot): Promise<void> {
  const tasks = registry(lot);
  await runStatisticsUpdates(db, tasks);
  await db.transaction(async (tx) => {
    await requestFullRecalculation(tx, 'recalculation');
  });
  await runDueTasks(db, tasks);
}

/** Whether the seeded database maps a player to the source, and what the screens show before and after the passes of `settle`. */
type ReadsAround = Readonly<{
  isMapped: boolean;
  before: PlayerReads;
  after: PlayerReads;
}>;

/**
 * What the screens show of a seeded database before and after `settle` when it maps a
 * player to the source, which a fixed point leaves equal. A database that maps none is
 * outside the proof (issue #993): nothing is read and no pass is run.
 */
export async function readsAroundPasses(db: Database, lot: Lot): Promise<ReadsAround> {
  const mappings = await establishedMappings(db);
  if (mappings.size === 0) {
    return { isMapped: false, before: new Map(), after: new Map() };
  }
  const before = await readsOf(db);
  await settle(db, lot);
  return { isMapped: true, before, after: await readsOf(db) };
}
