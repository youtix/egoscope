import { and, asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  boxScores,
  createTestDatabase,
  fetchQueueItems,
  games as gameRows,
  parameterOverrides,
  statsSourceVersions,
  taskRuns,
} from '@/lib/db';
import { ok } from '@/lib/result';
import { createFakeStatsSource } from '@/lib/stats-source';
import { DATABASE_TEST_TIMEOUT_MS, insertPlayer, leaguePlayerId } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import type { StoreRefusal } from './fetch-ingest';
import type { FetchQueueHooks } from './types';
import type { Database } from '@/lib/db';
import type { FakeStatsSource, Season } from '@/lib/stats-source';

const PROCESS_FAKE = Symbol.for('egoscope.runtime-cache.process-fake');
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = toEpochMs(Date.UTC(2026, 10, 25, 9));
// The run of the statistics fetch that reads the queue, started when it was due.
const RUNNING = {
  trigger: 'scheduled',
  dueAt: new Date(NOW),
  startedAt: new Date(NOW),
  passId: '5b0e2c4d-8a17-4f36-9c21-3d7e6a9f0b58',
} as const;
const FAR = toEpochMs(NOW + 3 * DAY);
// The wake plan a pass left: only the purge is due, three days later.
const PLAN = { computedAt: NOW, entries: [{ task: 'purge', dueAt: FAR }], probes: [] } as const;
// The default retry interval of the statistics source (STA-36).
const RETRY_INTERVAL_MS = 4 * HOUR;
// A retry interval of the owner's, other than the default (STA-36).
const OWNER_RETRY_INTERVAL_HOURS = 2.5;
// Checks of a run's signal, far more than any run of these tests makes: a run that spins on
// the fixed clock fails then, since no timer, the test's time limit included, fires while it
// spins.
const MAX_SIGNAL_CHECKS = 500;
const LAST_SEASON = '2025-26';
const PAST_SEASON = '2024-25';
// The season of the player file that a run reads: the coming one at the tests' instant.
const COMING_SEASON = '2026-27';
const P01 = leaguePlayerId('p01');
// The scope of a season's whole file: no one game, no manual refetch.
const SEASON_FILE = { gameId: null, isManualRefetch: false };
// The lines of p01 that the fake source's box scores of 2024-25 hold.
const P01_LINES_OF_PAST_SEASON = 16;
// A past season read whole, no unit left: the versions of its schedule, its lines and its
// directory, every line of p01, and his history stored once.
const PAST_SEASON_STORED = {
  units: [],
  versions: [
    { resource: 'season_box_scores', version: 'season_box_scores 2024-25 r1' },
    { resource: 'season_games', version: 'season_games 2024-25 r1' },
    { resource: 'season_players', version: 'season_players 2024-25 r1' },
  ],
  linesOfP01: P01_LINES_OF_PAST_SEASON,
  historyStored: [P01],
};

/** A run's signal, which fails the run once checked more than `MAX_SIGNAL_CHECKS` times. */
const spinGuard = (): AbortSignal => {
  const checks = Array.from({ length: MAX_SIGNAL_CHECKS }, () => false).values();
  return Object.defineProperty(new AbortController().signal, 'aborted', {
    get: () => checks.next().value ?? expect.unreachable('the run spun'),
  });
};

/** A hook's acceptance, once the event loop turned, as a hook that writes would answer. */
async function accepted() {
  await Promise.resolve();
  return ok(undefined);
}

/** The fetch queue, its requests and the wake plan, over a fresh fake of the runtime cache. */
async function load() {
  vi.resetModules();
  vi.stubEnv('EGOSCOPE_FAKES', 'runtime-cache');
  vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_fetch_requests');
  return {
    queue: await import('./fetch-queue'),
    requests: await import('./fetch-requests'),
    wakePlan: await import('@/lib/wake-plan'),
  };
}

describe('the requests of the fetch queue', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let clock: ReturnType<typeof fixedClock>;
  let fake: FakeStatsSource;
  let loaded: Awaited<ReturnType<typeof load>>;
  let taskRunId: number;
  let historyStored: string[];

  beforeEach(async () => {
    vi.stubGlobal(PROCESS_FAKE, undefined);
    clock = fixedClock(NOW);
    onTestFinished(installFakeClock(clock));
    loaded = await load();
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
    await loaded.wakePlan.writePlan(PLAN);
    fake = createFakeStatsSource();
    historyStored = [];
    const runs = await db
      .insert(taskRuns)
      .values({ taskKey: 'statistics-fetch', ...RUNNING })
      .returning({ id: taskRuns.id });
    taskRunId = runs[0]?.id ?? 0;
  }, DATABASE_TEST_TIMEOUT_MS);

  const context = () => ({
    db,
    source: fake,
    deadline: toEpochMs(clock.now() + DAY),
    signal: spinGuard(),
    taskRunId,
  });
  const hooks: FetchQueueHooks = {
    onCasesChanged: async () => accepted(),
    onTeamHistoryChanged: async () => accepted(),
    onHistoryStored: async (_tx, playerId) => {
      historyStored.push(playerId);
      return accepted();
    },
  };
  const run = async () => loaded.queue.processFetchQueue(context(), hooks);
  const enqueue = async (
    kind: 'season_games' | 'season_box_scores',
    season: Season,
    priority: 3 | 4,
  ) => loaded.queue.enqueue(db, { kind, season, isManualRefetch: false, priority });
  const units = async () => db.select().from(fetchQueueItems).orderBy(asc(fetchQueueItems.id));
  const planEntries = async () => {
    const reading = await loaded.wakePlan.readPlan(clock.now());
    return reading.ok ? reading.plan.entries : reading.error;
  };
  /**
   * What the past season stores: its units, the versions of its files, the number of p01's
   * lines in its games, and the players whose history the run stored.
   */
  const pastSeason = async () => {
    const lines = await db
      .select({ id: boxScores.id })
      .from(boxScores)
      .innerJoin(gameRows, eq(gameRows.id, boxScores.gameId))
      .where(and(eq(boxScores.playerId, P01), eq(gameRows.season, PAST_SEASON)));
    return {
      units: await units(),
      versions: await db
        .select({ resource: statsSourceVersions.resource, version: statsSourceVersions.version })
        .from(statsSourceVersions)
        .where(eq(statsSourceVersions.season, PAST_SEASON))
        .orderBy(asc(statsSourceVersions.resource)),
      linesOfP01: lines.length,
      historyStored,
    };
  };
  /** Follows p01 and stores the last season's games, which give the teams of the past one. */
  const followWithTeams = async () => {
    await insertPlayer(db, { source: 'p01' });
    await enqueue('season_games', LAST_SEASON, 3);
    await run();
  };

  it("[STA-36] [JOU-13] [STA-08] postpones a refused unit by the retry interval of the registry, pulls the wake plan to it, and requests its season's games at its level for unknown teams and games not stored only", async () => {
    await db
      .insert(parameterOverrides)
      .values({ parameterKey: 'games.retryIntervalHours', value: OWNER_RETRY_INTERVAL_HOURS });
    await enqueue('season_box_scores', LAST_SEASON, 4);
    const pending = await units();
    const leased = pending.map((row) => ({ ...row, kind: 'season_box_scores' as const }));
    const postponed = async (refusal: StoreRefusal) => {
      for (const unit of leased) {
        await loaded.requests.postpone(context(), unit, { refusal, season: LAST_SEASON });
      }
      const after = await units();
      const scopes = after.map(({ kind, season, gameId, isManualRefetch, priority }) => ({
        kind,
        season,
        gameId,
        isManualRefetch,
        priority,
      }));
      return [scopes, after];
    };
    await loaded.wakePlan.writePlan(PLAN);
    const retryAt = NOW + OWNER_RETRY_INTERVAL_HOURS * HOUR;

    await expect(postponed({ kind: 'player_not_found' })).resolves.toMatchObject([
      [{ kind: 'season_box_scores', season: LAST_SEASON, ...SEASON_FILE, priority: 4 }],
      [{ nextAttemptAt: new Date(retryAt), leaseExpiresAt: null }],
    ]);
    await expect(planEntries()).resolves.toStrictEqual([
      { task: 'purge', dueAt: FAR },
      { task: 'statistics-fetch', dueAt: retryAt },
    ]);
    const waitingForGames: readonly StoreRefusal[] = [
      { kind: 'unknown_teams', teams: ['1'] },
      { kind: 'games_not_stored' },
    ];
    for (const refusal of waitingForGames) {
      await db.delete(fetchQueueItems).where(eq(fetchQueueItems.kind, 'season_games'));
      const [requested] = await postponed(refusal);
      expect(requested).toStrictEqual([
        { kind: 'season_box_scores', season: LAST_SEASON, ...SEASON_FILE, priority: 4 },
        { kind: 'season_games', season: LAST_SEASON, ...SEASON_FILE, priority: 4 },
      ]);
    }
    await expect(planEntries()).resolves.toStrictEqual([
      { task: 'purge', dueAt: FAR },
      { task: 'statistics-fetch', dueAt: NOW },
    ]);
  });

  it('[JOU-13] [STA-36] requests, for a player file that names a team not stored yet, the games of the season it read, its unit having none', async () => {
    await loaded.queue.enqueue(db, { kind: 'player_records', isManualRefetch: false, priority: 2 });
    const pending = await units();
    const refusal: StoreRefusal = { kind: 'unknown_teams', teams: ['1'] };

    for (const file of pending) {
      const unit = { ...file, kind: 'player_records' as const };
      await loaded.requests.postpone(context(), unit, { refusal, season: COMING_SEASON });
    }

    await expect(units()).resolves.toMatchObject([
      { kind: 'player_records', season: null, priority: 2 },
      { kind: 'season_games', season: COMING_SEASON, ...SEASON_FILE, priority: 2 },
    ]);
  });

  it("[STA-08] [STA-42] [CL-STA-25] refuses a season's lines read before its games, requests them at the unit's level, then stores every line with the file's version", async () => {
    await followWithTeams();
    await enqueue('season_box_scores', PAST_SEASON, 3);

    await expect(run()).resolves.toStrictEqual(ok({ processed: 2, drained: true }));
    await expect(pastSeason()).resolves.toMatchObject({
      units: [
        {
          kind: 'season_box_scores',
          season: PAST_SEASON,
          nextAttemptAt: new Date(NOW + RETRY_INTERVAL_MS),
          leaseExpiresAt: null,
        },
      ],
      versions: [{ resource: 'season_games', version: 'season_games 2024-25 r1' }],
      linesOfP01: 0,
      historyStored: [],
    });
    clock.advance(RETRY_INTERVAL_MS);

    await expect(run()).resolves.toStrictEqual(ok({ processed: 1, drained: true }));
    await expect(pastSeason()).resolves.toStrictEqual(PAST_SEASON_STORED);
  });

  it("[STA-08] [STA-36] [CL-STA-25] keeps a season's lines, read while its games wait after an outage, until the games are stored", async () => {
    await followWithTeams();
    await enqueue('season_games', PAST_SEASON, 4);
    await enqueue('season_box_scores', PAST_SEASON, 4);
    fake.inject({ kind: 'outage', times: 1 });

    await expect(run()).resolves.toStrictEqual(ok({ processed: 2, drained: true }));
    await expect(pastSeason()).resolves.toMatchObject({
      units: [
        { kind: 'season_games', season: PAST_SEASON, priority: 4, waitReason: 'outage' },
        {
          kind: 'season_box_scores',
          season: PAST_SEASON,
          nextAttemptAt: new Date(NOW + RETRY_INTERVAL_MS),
        },
      ],
      versions: [],
      linesOfP01: 0,
      historyStored: [],
    });
    clock.advance(RETRY_INTERVAL_MS);

    await expect(run()).resolves.toStrictEqual(ok({ processed: 2, drained: true }));
    await expect(pastSeason()).resolves.toStrictEqual(PAST_SEASON_STORED);
  });
});
