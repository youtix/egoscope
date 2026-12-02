import { and, asc, eq, ne } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  boxScores,
  createTestDatabase,
  fetchQueueItems,
  followedPlayers,
  games as gameRows,
  journalEntries,
  playerDirectoryEntries,
  playerIndicators,
  playerTeamChanges,
  seasons,
  statCorrections,
  statsSourceVersions,
  taskRuns,
  teamSourceRefs,
} from '@/lib/db';
import { err, ok } from '@/lib/result';
import { createFakeStatsSource } from '@/lib/stats-source';
import { DATABASE_TEST_TIMEOUT_MS, insertPlayer, leaguePlayerId } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { changeMapping, confirmMapping } from './mapping';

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
// The run of the statistics fetch that reads the queue, started when it was due.
const RUNNING = {
  trigger: 'scheduled',
  dueAt: new Date(NOW),
  startedAt: new Date(NOW),
  passId: '5b0e2c4d-8a17-4f36-9c21-3d7e6a9f0b58',
} as const;
const SOURCE = 'sportsdataverse_espn';
const LAST_SEASON = '2025-26';
// A day before the first game of the last season.
const FOLLOWED_SINCE = Date.UTC(2025, 9, 1);
const P01 = leaguePlayerId('p01');
const P02 = leaguePlayerId('p02');
// A birthday that no invented player has, given by the source.
const ODD_BIRTHDAY = { birthdayMonth: 2, birthdayDay: 29, birthdayOrigin: 'stats_source' } as const;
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
        signal: new AbortController().signal,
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
  const records = async (isManualRefetch = false) =>
    queue.enqueue(db, { kind: 'player_records', isManualRefetch, priority: 3 });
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
  const casesOf = (cause: string) =>
    hooksCalled('cases').flatMap((call) =>
      call.hook === 'cases' ? call.changes.filter((change) => change.cause === cause) : [],
    );
  const birthdayOfP02 = async () =>
    db
      .select({
        birthdayMonth: followedPlayers.birthdayMonth,
        birthdayDay: followedPlayers.birthdayDay,
        birthdayOrigin: followedPlayers.birthdayOrigin,
      })
      .from(followedPlayers)
      .where(eq(followedPlayers.id, P02));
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

  it('[CL-STA-25] [CL-SEN-17] calls the hooks that the lines call for once, and none for a file not modified', async () => {
    const players = [P01, P02].toSorted(byCodeUnits);

    await readLastSeasonOfTwo();
    expect(hooksCalled('history')).toStrictEqual(
      players.map((playerId) => ({ hook: 'history', playerId })),
    );
    expect(casesOf('new_cases').map(({ scope }) => scope.playerIds)).toStrictEqual([players]);
    expect(hooksCalled('cases')).toHaveLength(2);
    log.length = 0;
    await lastSeasonBoxScores();
    await run();
    expect(log).toStrictEqual([]);
  });

  it('[JOU-13] [STA-25] dates a team change that the lines and the player file both give by the first game with the new team', async () => {
    await insertPlayer(db, { source: 'p02', overrides: { addedAt: new Date(FOLLOWED_SINCE) } });
    await games(LAST_SEASON);
    await run();
    const teamOf = async (ref: string) => {
      const [team] = await db
        .select({ teamId: teamSourceRefs.teamId })
        .from(teamSourceRefs)
        .where(eq(teamSourceRefs.sourceTeamRef, ref));
      return team?.teamId ?? 0;
    };
    const third = await teamOf('3');
    // Followed before the season with team 2, as the owner entered him.
    await db.insert(playerTeamChanges).values({
      playerId: P02,
      changedAt: new Date(FOLLOWED_SINCE),
      newTeamId: await teamOf('2'),
      origin: 'entered',
    });
    await lastSeasonBoxScores();
    await records();
    await run();
    const [firstWithThird] = await db
      .select({ gameId: boxScores.gameId, at: gameRows.scheduledStartAt })
      .from(boxScores)
      .innerJoin(gameRows, eq(gameRows.id, boxScores.gameId))
      .where(and(eq(boxScores.playerId, P02), eq(boxScores.teamId, third)))
      .orderBy(asc(gameRows.scheduledStartAt))
      .limit(1);
    const changes = await db
      .select({
        newTeamId: playerTeamChanges.newTeamId,
        gameId: playerTeamChanges.gameId,
        changedAt: playerTeamChanges.changedAt,
        origin: playerTeamChanges.origin,
      })
      .from(playerTeamChanges)
      .where(eq(playerTeamChanges.playerId, P02))
      .orderBy(asc(playerTeamChanges.changedAt));

    expect(changes.at(-1)).toStrictEqual({
      newTeamId: third,
      gameId: firstWithThird?.gameId,
      changedAt: firstWithThird?.at,
      origin: 'observed',
    });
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

  it('[STA-33] [STA-44] [CL-SEN-17] corrects a consolidated game on a manual refetch of that game only, the correction listed first', async () => {
    await insertPlayer(db, { source: 'p01' });
    await games(LAST_SEASON);
    await lastSeasonBoxScores();
    await run();
    const { gameId, ref, assists } = await firstLineOfP01();
    fake.correctBoxScore({ game: ref, player: 'p01', counts: { assists: assists + 1 } });
    log.length = 0;
    await queue.enqueue(db, {
      kind: 'season_box_scores',
      season: LAST_SEASON,
      gameId,
      isManualRefetch: true,
      priority: 1,
    });

    await expect(run()).resolves.toStrictEqual(ok({ processed: 1, drained: true }));
    await expect(
      db
        .select({
          playerId: statCorrections.playerId,
          gameId: statCorrections.gameId,
          element: statCorrections.element,
          oldValue: statCorrections.oldValue,
          newValue: statCorrections.newValue,
          origin: statCorrections.origin,
        })
        .from(statCorrections),
    ).resolves.toStrictEqual([
      {
        playerId: P01,
        gameId,
        element: 'assists',
        oldValue: assists,
        newValue: assists + 1,
        origin: 'manual_refetch',
      },
    ]);
    expect(causes()[0]).toBe('stats_correction');
    expect(casesOf('stats_correction')).toStrictEqual([
      {
        cause: 'stats_correction',
        scope: { kind: 'statistics_update', playerIds: [P01], gameIds: [gameId] },
      },
    ]);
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
      kind: 'season_box_scores',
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

  it("[CL-JOU-11] [CL-JOU-25] gives a player's first record of an identity, and only it, the birthday the source gives", async () => {
    await insertPlayer(db, { source: 'p02', overrides: ODD_BIRTHDAY });
    // The current season's games give the teams that the player file names, its directory the identities.
    await games('2026-27');
    await queue.enqueue(db, {
      kind: 'season_players',
      season: '2026-27',
      isManualRefetch: false,
      priority: 5,
    });
    await run();
    await records();
    await run();
    const first = await birthdayOfP02();
    await db.update(followedPlayers).set(ODD_BIRTHDAY).where(eq(followedPlayers.id, P02));
    await records(true);
    await run();
    const kept = await birthdayOfP02();
    clock.advance(MINUTE);
    const confirmed = await db.transaction(async (tx) => {
      await changeMapping(tx, { playerId: P02 });
      return confirmMapping(tx, { playerId: P02, sourcePlayerRef: 'p02' });
    });
    await records();
    await run();

    expect(first).toHaveLength(1);
    expect(first).not.toStrictEqual([ODD_BIRTHDAY]);
    expect(kept).toStrictEqual([ODD_BIRTHDAY]);
    expect(confirmed.ok).toBe(true);
    await expect(birthdayOfP02()).resolves.toStrictEqual(first);
  });

  it('[TRV-30] [CL-SEN-16] rolls the whole unit back when a hook refuses it, which leaves it due at once', async () => {
    await insertPlayer(db, { source: 'p01' });
    await games('2026-27');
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
});
