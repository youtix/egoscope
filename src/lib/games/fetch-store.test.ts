import { and, asc, eq, ne } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  boxScores,
  createTestDatabase,
  fetchQueueItems,
  games as gameRows,
  journalEntries,
  playerDirectoryEntries,
  playerIndicators,
  seasons,
  signalRollbacksAsAnotherCopy,
  statCorrections,
  statsSourceVersions,
  taskRuns,
} from '@/lib/db';
import { err, ok } from '@/lib/result';
import { createFakeStatsSource } from '@/lib/stats-source';
import { DATABASE_TEST_TIMEOUT_MS, insertPlayer, leaguePlayerId } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { finishUnit } from './fetch-store';

import type { CasesChanges, FetchQueueHooks } from './types';
import type { Database } from '@/lib/db';
import type { FakeStatsSource, Season, StatsSource } from '@/lib/stats-source';

const PROCESS_FAKE = Symbol.for('egoscope.runtime-cache.process-fake');
const MINUTE = 60_000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
// The default retry interval of the statistics source (STA-36).
const RETRY_INTERVAL_MS = 4 * HOUR;
const NOW = toEpochMs(Date.UTC(2026, 10, 25, 9));
// Checks of a run's signal, far more than any run of these tests makes: a run that spins on
// the fixed clock, a unit kept or leased again and again, fails then, since
// no timer, the test's time limit included, fires while it spins.
const MAX_SIGNAL_CHECKS = 500;

/** A run's signal, which fails the run once checked more than `MAX_SIGNAL_CHECKS` times. */
const spinGuard = (): AbortSignal => {
  const checks = Array.from({ length: MAX_SIGNAL_CHECKS }, () => false).values();
  return Object.defineProperty(new AbortController().signal, 'aborted', {
    get: () => checks.next().value ?? expect.unreachable('the run spun'),
  });
};
// The run of the statistics fetch that reads the queue, started when it was due.
const RUNNING = {
  trigger: 'scheduled',
  dueAt: new Date(NOW),
  startedAt: new Date(NOW),
  passId: '5b0e2c4d-8a17-4f36-9c21-3d7e6a9f0b58',
} as const;
const SOURCE = 'sportsdataverse_espn';
const LAST_SEASON = '2025-26';
const P01 = leaguePlayerId('p01');
const P02 = leaguePlayerId('p02');
const HOOK_REFUSAL = 'the hook refused the unit';

/** One call of a hook, with what it was given. */
type HookCall =
  | Readonly<{ hook: 'cases'; changes: CasesChanges }>
  | Readonly<{ hook: 'team' | 'history'; playerId: string }>;

const byCodeUnits = (left: string, right: string): number => (left < right ? -1 : 1);

/** A hook's acceptance, once the event loop turned, as a hook that writes would answer. */
async function accepted() {
  await Promise.resolve();
  return ok(undefined);
}

/** A hook's refusal, once the event loop turned. */
async function refused() {
  await Promise.resolve();
  return err(HOOK_REFUSAL);
}

/** Hooks that record each call in `log` and accept it. */
function spying(log: HookCall[]): FetchQueueHooks {
  return {
    onCasesChanged: async (_tx, changes) => {
      log.push({ hook: 'cases', changes });
      return accepted();
    },
    onTeamHistoryChanged: async (_tx, playerId) => {
      log.push({ hook: 'team', playerId });
      return accepted();
    },
    onHistoryStored: async (_tx, playerId) => {
      log.push({ hook: 'history', playerId });
      return accepted();
    },
  };
}

/** The fetch queue, over a fresh fake of the runtime cache. */
async function load() {
  vi.resetModules();
  vi.stubEnv('EGOSCOPE_FAKES', 'runtime-cache');
  vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_fetch_store');
  return import('./fetch-queue');
}

describe('the transaction of a fetch unit', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let clock: ReturnType<typeof fixedClock>;
  let fake: FakeStatsSource;
  let log: HookCall[];
  let queue: Awaited<ReturnType<typeof load>>;
  let taskRunId: number;

  beforeEach(async () => {
    vi.stubGlobal(PROCESS_FAKE, undefined);
    clock = fixedClock(NOW);
    onTestFinished(installFakeClock(clock));
    queue = await load();
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
    fake = createFakeStatsSource();
    log = [];
    const runs = await db
      .insert(taskRuns)
      .values({ taskKey: 'statistics-fetch', ...RUNNING })
      .returning({ id: taskRuns.id });
    taskRunId = runs[0]?.id ?? 0;
  }, DATABASE_TEST_TIMEOUT_MS);

  const run = async (
    options: Partial<{ source: StatsSource; hooks: FetchQueueHooks<string> }> = {},
  ) =>
    queue.processFetchQueue(
      {
        db,
        source: options.source ?? fake,
        deadline: toEpochMs(clock.now() + DAY),
        signal: spinGuard(),
        taskRunId,
      },
      options.hooks ?? spying(log),
    );
  const games = async (season: Season) =>
    queue.enqueue(db, { kind: 'season_games', season, isManualRefetch: false, priority: 2 });
  const lastSeasonBoxScores = async () =>
    queue.enqueue(db, {
      kind: 'season_box_scores',
      season: LAST_SEASON,
      isManualRefetch: false,
      priority: 3,
    });
  const units = async () => db.select().from(fetchQueueItems).orderBy(asc(fetchQueueItems.id));
  const gameIdsOf = async (season: Season) => {
    const rows = await db
      .select({ id: gameRows.id })
      .from(gameRows)
      .where(eq(gameRows.season, season))
      .orderBy(asc(gameRows.id));
    return rows.map(({ id }) => id);
  };
  const hooksCalled = (hook: HookCall['hook']) => log.filter((call) => call.hook === hook);
  const causes = () =>
    hooksCalled('cases').flatMap((call) =>
      call.hook === 'cases' ? call.changes.map(({ cause }) => cause) : [],
    );
  const newCases = () =>
    hooksCalled('cases').flatMap((call) =>
      call.hook === 'cases' ? call.changes.filter((change) => change.cause === 'new_cases') : [],
    );
  /** The first line of p01 that holds data, in the order of the games. */
  const firstLineOfP01 = async () => {
    const [line] = await db
      .select({ gameId: gameRows.id, ref: gameRows.sourceGameRef, assists: boxScores.assists })
      .from(boxScores)
      .innerJoin(gameRows, eq(gameRows.id, boxScores.gameId))
      .where(and(eq(boxScores.playerId, P01), ne(boxScores.status, 'unavailable')))
      .orderBy(asc(gameRows.id))
      .limit(1);
    return { gameId: line?.gameId ?? 0, ref: line?.ref ?? '', assists: line?.assists ?? 0 };
  };
  /** Follows p01 and p02, then reads the last season's games, lines and directory. */
  const readLastSeasonOfTwo = async () => {
    await insertPlayer(db, { source: 'p01' });
    await insertPlayer(db, { source: 'p02' });
    await games(LAST_SEASON);
    await lastSeasonBoxScores();
    return run();
  };

  it("[STA-32] [CL-STA-17] stores a season's games, journals a held-back row under the run, and changes the baseline of every followed player's cases", async () => {
    await insertPlayer(db, { source: 'p01' });
    await games('2026-27');

    await expect(run()).resolves.toStrictEqual(ok({ processed: 1, drained: true }));
    const gameIds = await gameIdsOf('2026-27');
    expect(gameIds.length).toBeGreaterThan(0);
    expect(log).toStrictEqual([
      {
        hook: 'cases',
        changes: [
          {
            cause: 'baseline_updated',
            scope: { kind: 'statistics_update', playerIds: [P01], gameIds },
          },
        ],
      },
    ]);
    await expect(
      db
        .select({ messageKey: journalEntries.messageKey, taskRunId: journalEntries.taskRunId })
        .from(journalEntries)
        .where(eq(journalEntries.messageKey, 'stats_status_unknown')),
    ).resolves.toStrictEqual([{ messageKey: 'stats_status_unknown', taskRunId }]);
    await expect(units()).resolves.toStrictEqual([]);
  });

  it("[STA-08] [STA-42] stores a season's lines and its directory from one download, with the version of each", async () => {
    await expect(readLastSeasonOfTwo()).resolves.toStrictEqual(ok({ processed: 2, drained: true }));
    await expect(
      db
        .select({ resource: statsSourceVersions.resource, version: statsSourceVersions.version })
        .from(statsSourceVersions)
        .orderBy(asc(statsSourceVersions.resource)),
    ).resolves.toStrictEqual([
      { resource: 'season_box_scores', version: 'season_box_scores 2025-26 r1' },
      { resource: 'season_games', version: 'season_games 2025-26 r1' },
      { resource: 'season_players', version: 'season_players 2025-26 r1' },
    ]);
    await expect(
      db
        .select({ ref: playerDirectoryEntries.sourcePlayerRef })
        .from(playerDirectoryEntries)
        .where(eq(playerDirectoryEntries.season, LAST_SEASON)),
    ).resolves.toContainEqual({ ref: 'p02' });
    await expect(
      db
        .selectDistinct({ playerId: boxScores.playerId })
        .from(boxScores)
        .where(ne(boxScores.status, 'unavailable'))
        .orderBy(asc(boxScores.playerId)),
    ).resolves.toStrictEqual([P01, P02].toSorted(byCodeUnits).map((playerId) => ({ playerId })));
    await expect(
      db
        .select({ playerId: playerIndicators.playerId })
        .from(playerIndicators)
        .orderBy(asc(playerIndicators.playerId)),
    ).resolves.toStrictEqual([P01, P02].toSorted(byCodeUnits).map((playerId) => ({ playerId })));
  });

  it('[CL-STA-25] [CL-SEN-17] [CL-JOU-03] calls the hooks that the lines call for once, not the team one when no entered change turns void or unconfirmed, and none for a file not modified', async () => {
    const players = [P01, P02].toSorted(byCodeUnits);

    await readLastSeasonOfTwo();
    expect(hooksCalled('history')).toStrictEqual(
      players.map((playerId) => ({ hook: 'history', playerId })),
    );
    // Both get lines and p02 a trade from his games, but neither had an entered change.
    expect(hooksCalled('team')).toStrictEqual([]);
    expect(newCases().map(({ scope }) => scope.playerIds)).toStrictEqual([players]);
    expect(hooksCalled('cases')).toHaveLength(2);
    log.length = 0;
    await lastSeasonBoxScores();
    await run();
    expect(log).toStrictEqual([]);
  });

  it('[CL-STA-25] counts no placeholder as a season of history, and derives a season once', async () => {
    await insertPlayer(db, { source: 'p01' });
    await games(LAST_SEASON);
    await run();
    const [firstGame = 0] = await gameIdsOf(LAST_SEASON);
    await db
      .insert(boxScores)
      .values({
        playerId: P01,
        gameId: firstGame,
        statsSource: SOURCE,
        sourcePlayerRef: 'p01',
        status: 'unavailable',
        hasRoundedMinutes: false,
        fetchedAt: new Date(NOW),
      })
      .onConflictDoNothing();
    await lastSeasonBoxScores();
    await run();
    const stored = hooksCalled('history');
    const line = await firstLineOfP01();
    fake.correctBoxScore({ game: line.ref, player: 'p01', counts: { assists: line.assists + 1 } });
    log.length = 0;
    await lastSeasonBoxScores();
    await run();

    expect(stored).toStrictEqual([{ hook: 'history', playerId: P01 }]);
    expect(hooksCalled('history')).toStrictEqual([]);
    await expect(db.select().from(statCorrections)).resolves.toStrictEqual([]);
  });

  it("[STA-36] [JOU-13] keeps a season's lines whose teams are not stored yet until its games, read first in the same run", async () => {
    await insertPlayer(db, { source: 'p01' });
    await lastSeasonBoxScores();

    await expect(run()).resolves.toStrictEqual(ok({ processed: 2, drained: true }));
    await expect(units()).resolves.toMatchObject([
      {
        kind: 'season_box_scores',
        season: LAST_SEASON,
        nextAttemptAt: new Date(NOW + RETRY_INTERVAL_MS),
        leaseExpiresAt: null,
      },
    ]);
    await expect(db.select().from(boxScores)).resolves.toStrictEqual([]);
    expect(causes()).toContain('baseline_updated');
    expect(hooksCalled('history')).toStrictEqual([]);
  });

  it('[STA-42] [CL-STA-30] writes the row of a season at the first answer that holds its file, its coverage pending until its games', async () => {
    await insertPlayer(db, { source: 'p01' });
    await games(LAST_SEASON);
    await queue.enqueue(db, {
      kind: 'season_players',
      season: '2024-25',
      isManualRefetch: false,
      priority: 3,
    });

    await expect(run()).resolves.toStrictEqual(ok({ processed: 2, drained: true }));
    await expect(
      db
        .select({ season: seasons.season, coverageFetchedAt: seasons.coverageFetchedAt })
        .from(seasons)
        .orderBy(asc(seasons.season)),
    ).resolves.toStrictEqual([
      { season: '2024-25', coverageFetchedAt: null },
      { season: LAST_SEASON, coverageFetchedAt: new Date(NOW) },
    ]);
  });

  it('[TRV-30] [CL-SEN-16] rolls the whole unit back when a hook refuses it, which leaves it due at once', async () => {
    await insertPlayer(db, { source: 'p01' });
    await games('2026-27');
    signalRollbacksAsAnotherCopy(db);
    const refusing: FetchQueueHooks<string> = {
      ...spying(log),
      onCasesChanged: async () => refused(),
    };

    await expect(run({ hooks: refusing })).resolves.toStrictEqual(err(HOOK_REFUSAL));
    await expect(db.select().from(statsSourceVersions)).resolves.toStrictEqual([]);
    await expect(gameIdsOf('2026-27')).resolves.toStrictEqual([]);
    await expect(units()).resolves.toMatchObject([
      { kind: 'season_games', nextAttemptAt: new Date(NOW), leaseExpiresAt: null },
    ]);
  });

  // allOrNothing, in fetch-store.ts.
  it('[TRV-30] throws the driver’s error, not the hook’s refusal, when the rollback of a refused unit ends in another error', async () => {
    await insertPlayer(db, { source: 'p01' });
    await games('2026-27');
    const refusing: FetchQueueHooks<string> = {
      ...spying(log),
      onCasesChanged: async (tx) => {
        vi.spyOn(tx, 'rollback').mockImplementation(() => {
          throw new Error('Connection lost');
        });
        return refused();
      },
    };

    await expect(run({ hooks: refusing })).rejects.toThrow('Connection lost');
    await expect(db.select().from(statsSourceVersions)).resolves.toStrictEqual([]);
    await expect(gameIdsOf('2026-27')).resolves.toStrictEqual([]);
  });

  it('[TRV-30] stops at a later hook that refuses, after the first accepted', async () => {
    await insertPlayer(db, { source: 'p01' });
    await games(LAST_SEASON);
    await lastSeasonBoxScores();
    const refusing: FetchQueueHooks<string> = {
      ...spying(log),
      onHistoryStored: async () => refused(),
    };

    await expect(run({ hooks: refusing })).resolves.toStrictEqual(err(HOOK_REFUSAL));
    await expect(db.select().from(boxScores)).resolves.toStrictEqual([]);
    await expect(units()).resolves.toMatchObject([
      { kind: 'season_box_scores', nextAttemptAt: new Date(NOW), leaseExpiresAt: null },
    ]);
  });

  it('[TRV-30] lets a hook that throws reject the run, its unit rolled back', async () => {
    await insertPlayer(db, { source: 'p01' });
    await games('2026-27');
    const throwing: FetchQueueHooks = {
      ...spying(log),
      onCasesChanged: async () => {
        await Promise.resolve();
        throw new Error('a bug in a hook');
      },
    };

    await expect(run({ hooks: throwing })).rejects.toThrow('a bug in a hook');
    await expect(gameIdsOf('2026-27')).resolves.toStrictEqual([]);
  });

  it('[STA-42] keeps a unit when a player is mapped while it is read, and reads his lines at once', async () => {
    await insertPlayer(db, { source: 'p01' });
    await games(LAST_SEASON);
    await run();
    await lastSeasonBoxScores();
    const asked: (readonly string[])[] = [];
    const mappedMeanwhile: StatsSource = {
      ...fake,
      getSeasonBoxScores: async (ctx, request) => {
        asked.push(request.players.toSorted(byCodeUnits));
        if (asked.length === 1) {
          clock.advance(MINUTE);
          await insertPlayer(db, { source: 'p02' });
        }
        return fake.getSeasonBoxScores(ctx, request);
      },
    };

    await expect(run({ source: mappedMeanwhile })).resolves.toStrictEqual(
      ok({ processed: 2, drained: true }),
    );
    expect(asked).toStrictEqual([['p01'], ['p01', 'p02']]);
    expect(hooksCalled('history')).toStrictEqual([
      { hook: 'history', playerId: P01 },
      { hook: 'history', playerId: P02 },
    ]);
    await expect(units()).resolves.toStrictEqual([]);
  });

  it('[TRV-30] [STA-40] keeps a unit that a request overtook while it was read, due at once, waiting for nothing and with no cursor', async () => {
    const rows = await db
      .insert(fetchQueueItems)
      .values({
        statsSource: SOURCE,
        kind: 'player_records',
        priority: 3,
        attempts: 2,
        waitReason: 'outage',
        failingSince: new Date(NOW - HOUR),
        cursor: '["x99"]',
        leaseExpiresAt: new Date(NOW + MINUTE),
        nextAttemptAt: new Date(NOW - HOUR),
        requestedAt: new Date(NOW + MINUTE),
      })
      .returning();
    const leased = rows.map((row) => ({ ...row, kind: 'player_records' as const }));

    await expect(
      db.transaction(async (tx) =>
        Promise.all(leased.map(async (unit) => finishUnit(tx, { unit, readAt: NOW }))),
      ),
    ).resolves.toStrictEqual([{ kind: 'kept', nextAttemptAt: NOW }]);
    await expect(units()).resolves.toMatchObject([
      {
        leaseExpiresAt: null,
        nextAttemptAt: new Date(NOW),
        attempts: 0,
        waitReason: null,
        failingSince: null,
        cursor: null,
      },
    ]);
  });

  it('[STA-36] [CL-STA-15] makes due at once, on a normal answer, a unit that waited after an outage', async () => {
    await db.insert(fetchQueueItems).values({
      statsSource: SOURCE,
      kind: 'season_players',
      season: LAST_SEASON,
      priority: 5,
      attempts: 1,
      waitReason: 'outage',
      failingSince: new Date(NOW - HOUR),
      nextAttemptAt: new Date(NOW + HOUR),
      requestedAt: new Date(NOW - HOUR),
    });
    await games(LAST_SEASON);

    await expect(run()).resolves.toStrictEqual(ok({ processed: 2, drained: true }));
    await expect(units()).resolves.toStrictEqual([]);
  });

  it('[CL-STA-25] derives the history of a season stored for the first time for a player with lines of another season', async () => {
    await insertPlayer(db, { source: 'p01' });
    await games(LAST_SEASON);
    await games('2026-27');
    await lastSeasonBoxScores();
    await run();
    log.length = 0;
    await queue.enqueue(db, {
      kind: 'season_box_scores',
      season: '2026-27',
      isManualRefetch: false,
      priority: 3,
    });

    await expect(run()).resolves.toStrictEqual(ok({ processed: 1, drained: true }));
    expect(hooksCalled('history')).toStrictEqual([{ hook: 'history', playerId: P01 }]);
  });

  it('[STA-42] [TRV-30] keeps a player-file unit when a player is mapped while it is read, and changes no other unit', async () => {
    const inserted = await db
      .insert(fetchQueueItems)
      .values([
        {
          statsSource: SOURCE,
          kind: 'player_records',
          priority: 3,
          leaseExpiresAt: new Date(NOW + MINUTE),
          nextAttemptAt: new Date(NOW - HOUR),
          requestedAt: new Date(NOW - HOUR),
        },
        {
          statsSource: SOURCE,
          kind: 'season_games',
          season: LAST_SEASON,
          priority: 4,
          attempts: 2,
          waitReason: 'outage',
          failingSince: new Date(NOW - HOUR),
          leaseExpiresAt: new Date(NOW + MINUTE),
          nextAttemptAt: new Date(NOW + HOUR),
          requestedAt: new Date(NOW - HOUR),
        },
      ])
      .returning();
    const [fileUnit, waiting] = inserted;
    const leased = inserted.slice(0, 1).map((row) => ({ ...row, kind: 'player_records' as const }));
    // Mapped now, after the unit's read took its players.
    await insertPlayer(db, { source: 'p01' });

    await expect(
      db.transaction(async (tx) =>
        Promise.all(
          leased.map(async (unit) => finishUnit(tx, { unit, readAt: toEpochMs(NOW - MINUTE) })),
        ),
      ),
    ).resolves.toStrictEqual([{ kind: 'kept', nextAttemptAt: NOW }]);
    await expect(units()).resolves.toStrictEqual([
      { ...fileUnit, leaseExpiresAt: null, nextAttemptAt: new Date(NOW) },
      waiting,
    ]);
  });
});
