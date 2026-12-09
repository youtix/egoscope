import { asc } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  createTestDatabase,
  fetchQueueItems,
  parameterOverrides,
  seasons,
  statsSourceVersions,
  taskRuns,
} from '@/lib/db';
import { err, ok } from '@/lib/result';
import { createFakeStatsSource } from '@/lib/stats-source';
import { DATABASE_TEST_TIMEOUT_MS, insertPlayer } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import type { FetchQueueHooks } from './types';
import type { Database } from '@/lib/db';
import type {
  FakeStatsSource,
  Season,
  SeasonRequest,
  SourceVersion,
  StatsSource,
} from '@/lib/stats-source';
import type { EpochMs } from '@/lib/time';

const PROCESS_FAKE = Symbol.for('egoscope.runtime-cache.process-fake');
const MINUTE = 60_000;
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
// Between the seasons, before the first games of 2026-27 on 20 October.
const BETWEEN_SEASONS = toEpochMs(Date.UTC(2026, 9, 1, 9));
const FAR = toEpochMs(NOW + 3 * DAY);
// The wake plan a pass left: only the purge is due, three days later.
const PLAN = { computedAt: NOW, entries: [{ task: 'purge', dueAt: FAR }], probes: [] } as const;
const SOURCE = 'sportsdataverse_espn';
/** A hook's acceptance, once the event loop turned, as a hook that writes would answer. */
async function accepted() {
  await Promise.resolve();
  return ok(undefined);
}
const QUIET: FetchQueueHooks = {
  onCasesChanged: async () => accepted(),
  onTeamHistoryChanged: async () => accepted(),
  onHistoryStored: async () => accepted(),
};

/** One read that the source answered: its operation, season and the version it was sent. */
type Call = Readonly<{ operation: string; season: Season; knownVersion: SourceVersion | null }>;

// More reads than any test asks for: a run that reads again and again, such as one that
// leases a waiting unit, then fails at once instead of spinning until the test times out.
const MAX_CALLS = 50;

/** The source, every read it is asked recorded in `calls`, at most `MAX_CALLS`. */
function recorded(fake: StatsSource, calls: Call[]): StatsSource {
  const note = (operation: string, { season, knownVersion }: SeasonRequest): void => {
    calls.push({ operation, season, knownVersion });
    if (calls.length > MAX_CALLS) {
      throw new Error(`The run asked the source more than ${String(MAX_CALLS)} times.`);
    }
  };
  return {
    ...fake,
    getSeasonGames: async (ctx, request) => {
      note('games', request);
      return fake.getSeasonGames(ctx, request);
    },
    getSeasonBoxScores: async (ctx, request) => {
      note('box_scores', request);
      return fake.getSeasonBoxScores(ctx, request);
    },
    getSeasonPlayers: async (ctx, request) => {
      note('directory', request);
      return fake.getSeasonPlayers(ctx, request);
    },
    getPlayerRecords: async (ctx, request) => {
      note('records', request);
      return fake.getPlayerRecords(ctx, request);
    },
  };
}

/** The fetch queue and the wake plan, over a fresh fake of the runtime cache. */
async function load() {
  vi.resetModules();
  vi.stubEnv('EGOSCOPE_FAKES', 'runtime-cache');
  vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_fetch_queue');
  return { queue: await import('./fetch-queue'), wakePlan: await import('@/lib/wake-plan') };
}

describe('the fetch queue', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let clock: ReturnType<typeof fixedClock>;
  let fake: FakeStatsSource;
  let calls: Call[];
  let loaded: Awaited<ReturnType<typeof load>>;
  let taskRunId: number;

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
    calls = [];
    const runs = await db
      .insert(taskRuns)
      .values({ taskKey: 'statistics-fetch', ...RUNNING })
      .returning({ id: taskRuns.id });
    taskRunId = runs[0]?.id ?? 0;
  }, DATABASE_TEST_TIMEOUT_MS);

  const context = (budget: Partial<{ deadline: EpochMs; signal: AbortSignal }> = {}) => ({
    db,
    source: recorded(fake, calls),
    deadline: toEpochMs(clock.now() + DAY),
    signal: new AbortController().signal,
    taskRunId,
    ...budget,
  });
  const run = async (
    budget: Partial<{ deadline: EpochMs; signal: AbortSignal }> = {},
    hooks: FetchQueueHooks<string> = QUIET,
  ) => loaded.queue.processFetchQueue(context(budget), hooks);
  const units = async () =>
    db
      .select({
        kind: fetchQueueItems.kind,
        season: fetchQueueItems.season,
        gameId: fetchQueueItems.gameId,
        isManualRefetch: fetchQueueItems.isManualRefetch,
        priority: fetchQueueItems.priority,
      })
      .from(fetchQueueItems)
      .orderBy(asc(fetchQueueItems.id));
  const rows = async () => db.select().from(fetchQueueItems).orderBy(asc(fetchQueueItems.id));
  const planEntries = async () => {
    const reading = await loaded.wakePlan.readPlan(clock.now());
    return reading.ok ? reading.plan.entries : reading.error;
  };
  const seasonUnit =
    (kind: 'season_games' | 'season_box_scores' | 'season_players') =>
    async (season: Season, priority: 1 | 2 | 3 | 4 | 5) =>
      loaded.queue.enqueue(db, { kind, season, isManualRefetch: false, priority });
  const games = seasonUnit('season_games');
  const boxScores = seasonUnit('season_box_scores');
  const directory = seasonUnit('season_players');
  const records = async (priority: 1 | 2 | 3 | 4 | 5) =>
    loaded.queue.enqueue(db, { kind: 'player_records', isManualRefetch: false, priority });

  it('[STA-40] keeps one pending unit per scope, raising its level instead of adding one', async () => {
    await games('2025-26', 4);
    await games('2025-26', 2);
    await games('2025-26', 5);
    await loaded.queue.enqueue(db, {
      kind: 'season_games',
      season: '2025-26',
      isManualRefetch: true,
      priority: 3,
    });
    await boxScores('2025-26', 3);
    await records(2);
    await records(1);

    await expect(units()).resolves.toStrictEqual([
      {
        kind: 'season_games',
        season: '2025-26',
        gameId: null,
        isManualRefetch: false,
        priority: 2,
      },
      { kind: 'season_games', season: '2025-26', gameId: null, isManualRefetch: true, priority: 3 },
      {
        kind: 'season_box_scores',
        season: '2025-26',
        gameId: null,
        isManualRefetch: false,
        priority: 3,
      },
      { kind: 'player_records', season: null, gameId: null, isManualRefetch: false, priority: 1 },
    ]);
  });

  it("[STA-40] [TRV-30] pulls the wake plan to the unit's next attempt, which a unit waiting after a setback keeps", async () => {
    const retryAt = toEpochMs(NOW + 2 * HOUR);
    await db.insert(fetchQueueItems).values({
      statsSource: SOURCE,
      kind: 'season_games',
      season: '2025-26',
      priority: 4,
      attempts: 1,
      waitReason: 'outage',
      failingSince: new Date(NOW - HOUR),
      nextAttemptAt: new Date(retryAt),
      requestedAt: new Date(NOW - HOUR),
    });

    await expect(games('2025-26', 2)).resolves.toBe(retryAt);
    await expect(planEntries()).resolves.toStrictEqual([
      { task: 'purge', dueAt: FAR },
      { task: 'statistics-fetch', dueAt: retryAt },
    ]);
    await expect(rows()).resolves.toMatchObject([
      { priority: 2, attempts: 1, waitReason: 'outage', nextAttemptAt: new Date(retryAt) },
    ]);

    await expect(records(3)).resolves.toBe(NOW);
    await expect(planEntries()).resolves.toStrictEqual([
      { task: 'purge', dueAt: FAR },
      { task: 'statistics-fetch', dueAt: NOW },
    ]);
  });

  it('[TRV-30] gives the earliest due unit, a leased one when its lease lapses, and leaves the probe out', async () => {
    await expect(loaded.queue.nextDueAt(db)).resolves.toBeNull();

    await db.insert(fetchQueueItems).values([
      {
        statsSource: SOURCE,
        kind: 'publication_probe',
        priority: 1,
        nextAttemptAt: new Date(NOW - HOUR),
      },
      {
        statsSource: SOURCE,
        kind: 'season_games',
        season: '2025-26',
        priority: 3,
        nextAttemptAt: new Date(NOW + 3 * HOUR),
      },
      {
        statsSource: SOURCE,
        kind: 'season_players',
        season: '2024-25',
        priority: 5,
        nextAttemptAt: new Date(NOW - HOUR),
        leaseExpiresAt: new Date(NOW + 2 * HOUR),
      },
    ]);

    await expect(loaded.queue.nextDueAt(db)).resolves.toBe(NOW + 2 * HOUR);
  });

  it("[STA-40] reads by level, the newest season first and a season's games first, the player file after the seasons of its level", async () => {
    await insertPlayer(db, { source: 'p01' });
    await directory('2024-25', 5);
    await games('2025-26', 3);
    await boxScores('2025-26', 3);
    await records(3);
    await games('2026-27', 2);
    await boxScores('2024-25', 3);

    await expect(run()).resolves.toStrictEqual(ok({ processed: 6, drained: true }));
    expect(calls).toStrictEqual([
      { operation: 'games', season: '2026-27', knownVersion: null },
      { operation: 'games', season: '2025-26', knownVersion: null },
      { operation: 'box_scores', season: '2025-26', knownVersion: null },
      { operation: 'directory', season: '2025-26', knownVersion: null },
      { operation: 'box_scores', season: '2024-25', knownVersion: null },
      { operation: 'directory', season: '2024-25', knownVersion: null },
      { operation: 'records', season: '2026-27', knownVersion: null },
      { operation: 'directory', season: '2024-25', knownVersion: 'season_players 2024-25 r1' },
    ]);
    await expect(units()).resolves.toStrictEqual([]);
  });

  it("[JOU-13] [STA-40] reads the player file after the current season's due box scores, whatever their level", async () => {
    await insertPlayer(db, { source: 'p01' });
    await records(1);
    await boxScores('2026-27', 3);
    await games('2026-27', 2);

    await expect(run()).resolves.toStrictEqual(ok({ processed: 3, drained: true }));
    expect(calls.map(({ operation, season }) => `${operation} ${season}`)).toStrictEqual([
      'games 2026-27',
      'box_scores 2026-27',
      'directory 2026-27',
      'records 2026-27',
    ]);
  });

  it('[TRV-30] takes over a unit whose lease lapsed and leaves one that another run holds', async () => {
    const leased = (
      season: Season,
      leaseExpiresAt: EpochMs,
    ): typeof fetchQueueItems.$inferInsert => ({
      statsSource: SOURCE,
      kind: 'season_games',
      season,
      priority: 3,
      nextAttemptAt: new Date(NOW - HOUR),
      requestedAt: new Date(NOW - HOUR),
      leaseExpiresAt: new Date(leaseExpiresAt),
    });
    await db
      .insert(fetchQueueItems)
      .values([
        leased('2025-26', toEpochMs(NOW - MINUTE)),
        leased('2024-25', toEpochMs(NOW + MINUTE)),
      ]);

    await expect(run()).resolves.toStrictEqual(ok({ processed: 1, drained: true }));
    expect(calls).toStrictEqual([{ operation: 'games', season: '2025-26', knownVersion: null }]);
    await expect(rows()).resolves.toMatchObject([
      { season: '2024-25', leaseExpiresAt: new Date(NOW + MINUTE) },
    ]);
    await expect(loaded.queue.nextDueAt(db)).resolves.toBe(NOW + MINUTE);
  });

  it('[CL-STA-22] drops a unit of a season that the source does not cover, without calling it', async () => {
    await games('2023-24', 5);

    await expect(run()).resolves.toStrictEqual(ok({ processed: 1, drained: true }));
    expect(calls).toStrictEqual([]);
    await expect(units()).resolves.toStrictEqual([]);
    await expect(db.select().from(seasons)).resolves.toStrictEqual([]);
  });

  it('[STA-40] leaves the publication probe to the daily update', async () => {
    await db.insert(fetchQueueItems).values({
      statsSource: SOURCE,
      kind: 'publication_probe',
      priority: 1,
      nextAttemptAt: new Date(NOW - HOUR),
    });

    await expect(run()).resolves.toStrictEqual(ok({ processed: 0, drained: true }));
    await expect(units()).resolves.toMatchObject([{ kind: 'publication_probe' }]);
  });

  it('[STA-36] [CL-STA-15] makes a unit that met an outage wait an hour, pulls the wake plan to it, then reads it', async () => {
    fake.inject({ kind: 'outage', times: 1 });
    await games('2026-27', 2);
    await loaded.wakePlan.writePlan(PLAN);

    await expect(run()).resolves.toStrictEqual(ok({ processed: 1, drained: true }));
    await expect(rows()).resolves.toMatchObject([
      {
        attempts: 1,
        waitReason: 'outage',
        nextAttemptAt: new Date(NOW + HOUR),
        leaseExpiresAt: null,
      },
    ]);
    await expect(planEntries()).resolves.toStrictEqual([
      { task: 'purge', dueAt: FAR },
      { task: 'statistics-fetch', dueAt: NOW + HOUR },
    ]);

    clock.advance(HOUR);
    await expect(run()).resolves.toStrictEqual(ok({ processed: 1, drained: true }));
    await expect(
      Promise.all([
        units(),
        db.select({ resource: statsSourceVersions.resource }).from(statsSourceVersions),
      ]),
    ).resolves.toStrictEqual([[], [{ resource: 'season_games' }]]);
  });

  it('[CL-STA-30] drops a coming-season file not published yet, and stops a current-season file past its due date', async () => {
    fake.inject({ kind: 'not_published', resource: 'season_box_scores', season: '2026-27' });
    await games('2026-27', 1);
    await boxScores('2026-27', 3);
    await games('2027-28', 4);

    await expect(run()).resolves.toStrictEqual(ok({ processed: 3, drained: true }));
    await expect(rows()).resolves.toMatchObject([
      { kind: 'season_box_scores', season: '2026-27', schemaChangedAt: new Date(NOW) },
    ]);
    // No answer held a file of 2027-28: it has no row, which would record a first publication.
    await expect(db.select({ season: seasons.season }).from(seasons)).resolves.toStrictEqual([
      { season: '2026-27' },
    ]);
  });

  it('[TRV-30] stops at the deadline of the run and at its signal, leaving every unit due', async () => {
    await games('2025-26', 3);
    const stopped = new AbortController();
    stopped.abort();
    // A run that read in spite of its signal would end at once, past its deadline.
    const source = recorded(fake, calls);
    const pastTheDeadline: StatsSource = {
      ...source,
      getSeasonGames: async (ctx, request) => {
        clock.advance(2 * DAY);
        return source.getSeasonGames(ctx, request);
      },
    };

    await expect(run({ deadline: NOW })).resolves.toStrictEqual(
      ok({ processed: 0, drained: false }),
    );
    await expect(
      loaded.queue.processFetchQueue(
        { ...context({ signal: stopped.signal }), source: pastTheDeadline },
        QUIET,
      ),
    ).resolves.toStrictEqual(ok({ processed: 0, drained: false }));
    expect(calls).toStrictEqual([]);
    await expect(rows()).resolves.toMatchObject([
      { season: '2025-26', leaseExpiresAt: null, nextAttemptAt: new Date(NOW) },
    ]);
  });

  it("[CL-STA-15] [CL-STA-30] stops a current-season file that the source published once and no longer answers, before any due date, and takes a past season's as data", async () => {
    const publishedOnce = (season: Season): typeof statsSourceVersions.$inferInsert => ({
      statsSource: SOURCE,
      resource: 'season_players',
      season,
      version: `season_players ${season} r1`,
      fetchedAt: new Date(NOW - DAY),
    });
    fake.inject({ kind: 'not_published', resource: 'season_players', season: '2026-27' });
    fake.inject({ kind: 'not_published', resource: 'season_players', season: '2024-25' });
    await db
      .insert(statsSourceVersions)
      .values([publishedOnce('2026-27'), publishedOnce('2024-25')]);
    await directory('2026-27', 3);
    await directory('2024-25', 3);

    await expect(run()).resolves.toStrictEqual(ok({ processed: 2, drained: true }));
    await expect(rows()).resolves.toMatchObject([
      { kind: 'season_players', season: '2026-27', schemaChangedAt: new Date(NOW) },
    ]);
  });

  it("[CL-STA-30] judges a missing file of the coming season by the first game day of that season, not of an earlier one, and the daily update's cut-off in the owner's zone", async () => {
    // Between seasons: the coming season, whose first games are on 20 October, is the current one.
    clock.advance(BETWEEN_SEASONS - NOW);
    fake.inject({ kind: 'not_published', resource: 'season_box_scores', season: '2026-27' });
    await games('2025-26', 2);
    await games('2026-27', 2);
    await boxScores('2026-27', 3);

    await expect(run()).resolves.toStrictEqual(ok({ processed: 3, drained: true }));
    expect(calls.at(-1)).toStrictEqual({
      operation: 'box_scores',
      season: '2026-27',
      knownVersion: null,
    });
    await expect(rows()).resolves.toStrictEqual([]);
    // The cut-off, 20:00 on 21 October, the day after the first games, in Los Angeles: 03:00 UTC on the 22nd.
    await db
      .insert(parameterOverrides)
      .values({ parameterKey: 'display.timeZone', value: 'America/Los_Angeles' });
    clock.advance(Date.UTC(2026, 9, 22, 2) - clock.now());
    await boxScores('2026-27', 3);
    await run();
    const beforeTheCutoff = await rows();
    clock.advance(2 * HOUR);
    await boxScores('2026-27', 3);
    await run();

    expect(beforeTheCutoff).toStrictEqual([]);
    await expect(rows()).resolves.toMatchObject([
      { season: '2026-27', schemaChangedAt: new Date(Date.UTC(2026, 9, 22, 4)) },
    ]);
  });

  it('[TRV-30] [STA-42] pulls the wake plan to a unit kept for a player mapped while it was read, the run over right after', async () => {
    await insertPlayer(db, { source: 'p01' });
    await games('2025-26', 2);
    await run();
    await boxScores('2025-26', 3);
    await loaded.wakePlan.writePlan(PLAN);
    const mappedMeanwhile: StatsSource = {
      ...fake,
      getSeasonBoxScores: async (ctx, request) => {
        clock.advance(MINUTE);
        await insertPlayer(db, { source: 'p02' });
        return fake.getSeasonBoxScores(ctx, request);
      },
    };
    const budget = { ...context({ deadline: toEpochMs(NOW + MINUTE) }), source: mappedMeanwhile };

    await expect(loaded.queue.processFetchQueue(budget, QUIET)).resolves.toStrictEqual(
      ok({ processed: 1, drained: false }),
    );
    await expect(rows()).resolves.toMatchObject([
      { kind: 'season_box_scores', nextAttemptAt: new Date(NOW + MINUTE), leaseExpiresAt: null },
    ]);
    await expect(planEntries()).resolves.toStrictEqual([
      { task: 'purge', dueAt: FAR },
      { task: 'statistics-fetch', dueAt: NOW + MINUTE },
    ]);
  });

  it("[STA-36] [JOU-13] postpones a refused unit by the retry interval, pulls the wake plan to it, and requests its season's games at its level for unknown teams only", async () => {
    await boxScores('2025-26', 4);
    const pending = await rows();
    const leased = pending.map((row) => ({ ...row, kind: 'season_box_scores' as const }));
    const postponed = async (refusal: Parameters<typeof loaded.queue.postpone>[2]['refusal']) => {
      for (const unit of leased) {
        await loaded.queue.postpone(context(), unit, { refusal, season: '2025-26' });
      }
      return Promise.all([units(), planEntries()]);
    };
    await loaded.wakePlan.writePlan(PLAN);
    const retryAt = new Date(NOW + 4 * HOUR);

    await expect(postponed({ kind: 'player_not_found' })).resolves.toStrictEqual([
      [
        {
          kind: 'season_box_scores',
          season: '2025-26',
          gameId: null,
          isManualRefetch: false,
          priority: 4,
        },
      ],
      [
        { task: 'purge', dueAt: FAR },
        { task: 'statistics-fetch', dueAt: retryAt.getTime() },
      ],
    ]);
    await expect(rows()).resolves.toMatchObject([{ nextAttemptAt: retryAt, leaseExpiresAt: null }]);
    await expect(postponed({ kind: 'unknown_teams', teams: ['1'] })).resolves.toMatchObject([
      [
        { kind: 'season_box_scores', priority: 4 },
        { kind: 'season_games', season: '2025-26', isManualRefetch: false, priority: 4 },
      ],
      [{ task: 'purge' }, { task: 'statistics-fetch', dueAt: NOW }],
    ]);
  });

  it('[TRV-30] [CL-SEN-16] pulls the wake plan to a unit that a hook refused, due again at once', async () => {
    await insertPlayer(db, { source: 'p01' });
    await games('2026-27', 2);
    await loaded.wakePlan.writePlan(PLAN);
    const refusing: FetchQueueHooks<string> = {
      ...QUIET,
      onCasesChanged: async () => {
        await Promise.resolve();
        return err('the hook refused the unit');
      },
    };

    await expect(run({}, refusing)).resolves.toStrictEqual(err('the hook refused the unit'));
    await expect(planEntries()).resolves.toStrictEqual([
      { task: 'purge', dueAt: FAR },
      { task: 'statistics-fetch', dueAt: NOW },
    ]);
  });
});
