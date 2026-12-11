import { and, asc, eq, inArray, ne } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  boxScores,
  createTestDatabase,
  followedPlayers,
  games as gameRows,
  mappingCandidates,
  playerTeamChanges,
  statCorrections,
  statsSourceMappings,
  statsSourceVersions,
  taskRuns,
  teamSourceRefs,
} from '@/lib/db';
import { ok } from '@/lib/result';
import { createFakeStatsSource } from '@/lib/stats-source';
import { DATABASE_TEST_TIMEOUT_MS, insertPlayer, leaguePlayerId } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { changeMapping, confirmMapping } from './mapping';

import type { CasesChanges, FetchQueueHooks } from './types';
import type { Database } from '@/lib/db';
import type { FakeStatsSource, Season, SourceGame, StatsSource } from '@/lib/stats-source';

const PROCESS_FAKE = Symbol.for('egoscope.runtime-cache.process-fake');
const MINUTE = 60_000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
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
const LAST_SEASON = '2025-26';
const CURRENT_SEASON = '2026-27';
// A day before the first game of the last season.
const FOLLOWED_SINCE = Date.UTC(2025, 9, 1);
const P01 = leaguePlayerId('p01');
const P02 = leaguePlayerId('p02');
// A birthday that no invented player has, given by the source.
const ODD_BIRTHDAY = { birthdayMonth: 2, birthdayDay: 29, birthdayOrigin: 'stats_source' } as const;

/** One call of a hook, with what it was given. */
type HookCall =
  | Readonly<{ hook: 'cases'; changes: CasesChanges }>
  | Readonly<{ hook: 'team' | 'history'; playerId: string }>;

// No line, for a destructuring that finds none.
const NO_LINE = { gameId: 0, ref: '', assists: 0 };

const byCodeUnits = (left: string, right: string): number => (left < right ? -1 : 1);

/** A hook's acceptance, once the event loop turned, as a hook that writes would answer. */
async function accepted() {
  await Promise.resolve();
  return ok(undefined);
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
  vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_fetch_ingest');
  return import('./fetch-queue');
}

describe('the rows that a fetch unit stores', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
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

  const run = async (source: StatsSource = fake) => {
    const deadline = toEpochMs(clock.now() + DAY);
    return queue.processFetchQueue(
      { db, source, deadline, signal: spinGuard(), taskRunId },
      spying(log),
    );
  };
  const games = async (season: Season, isManualRefetch = false) =>
    queue.enqueue(db, { kind: 'season_games', season, isManualRefetch, priority: 2 });
  const lastSeasonBoxScores = async () =>
    queue.enqueue(db, {
      kind: 'season_box_scores',
      season: LAST_SEASON,
      isManualRefetch: false,
      priority: 3,
    });
  const refetch = async (gameId: number) =>
    queue.enqueue(db, {
      kind: 'season_box_scores',
      season: LAST_SEASON,
      gameId,
      isManualRefetch: true,
      priority: 1,
    });
  const records = async (isManualRefetch = false) =>
    queue.enqueue(db, { kind: 'player_records', isManualRefetch, priority: 3 });
  const hooksCalled = (hook: HookCall['hook']) => log.filter((call) => call.hook === hook);
  const casesOf = (cause: string) =>
    hooksCalled('cases').flatMap((call) =>
      call.hook === 'cases' ? call.changes.filter((change) => change.cause === cause) : [],
    );
  const teamOf = async (ref: string) => {
    const [team] = await db
      .select({ teamId: teamSourceRefs.teamId })
      .from(teamSourceRefs)
      .where(eq(teamSourceRefs.sourceTeamRef, ref));
    return team?.teamId ?? 0;
  };
  const birthdayOf = async (playerId: string) =>
    db
      .select({
        birthdayMonth: followedPlayers.birthdayMonth,
        birthdayDay: followedPlayers.birthdayDay,
        birthdayOrigin: followedPlayers.birthdayOrigin,
      })
      .from(followedPlayers)
      .where(eq(followedPlayers.id, playerId));
  /** A player's lines that hold data, in the order of the games. */
  const linesOf = async (playerId: string) =>
    db
      .select({ gameId: gameRows.id, ref: gameRows.sourceGameRef, assists: boxScores.assists })
      .from(boxScores)
      .innerJoin(gameRows, eq(gameRows.id, boxScores.gameId))
      .where(and(eq(boxScores.playerId, playerId), ne(boxScores.status, 'unavailable')))
      .orderBy(asc(gameRows.id));
  /** The games of p02's lines in the source's file of the last season, read whole. */
  const sourceGamesOfP02 = async () => {
    const call = { deadline: toEpochMs(clock.now() + HOUR), signal: new AbortController().signal };
    const read = { season: LAST_SEASON, players: ['p02'], knownVersion: null };
    const outcome = await fake.getSeasonBoxScores(call, read);
    const lines = outcome.ok && outcome.value.kind === 'read' ? outcome.value.data : [];
    return lines
      .filter((line) => line.player === 'p02')
      .map((line) => line.game)
      .toSorted(byCodeUnits);
  };
  const boxScoreVersion = async () =>
    db
      .select({ version: statsSourceVersions.version, fetchedAt: statsSourceVersions.fetchedAt })
      .from(statsSourceVersions)
      .where(eq(statsSourceVersions.resource, 'season_box_scores'));

  it('[JOU-13] [STA-25] dates a team change that the lines and the player file both give by the first game with the new team', async () => {
    await insertPlayer(db, { source: 'p02', overrides: { addedAt: new Date(FOLLOWED_SINCE) } });
    await games(LAST_SEASON);
    await run();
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

  it("[CL-JOU-11] [CL-JOU-25] gives a player's first record of an identity, and only it, the birthday the source gives", async () => {
    await insertPlayer(db, { source: 'p01' });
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
    const first = await birthdayOf(P02);
    // The owner's corrections, of both players, read long ago.
    await db
      .update(followedPlayers)
      .set(ODD_BIRTHDAY)
      .where(inArray(followedPlayers.id, [P01, P02]));
    await records(true);
    await run();
    const kept = await birthdayOf(P02);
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
    // The first record of p02's new identity, and none of p01's, read long ago.
    await expect(Promise.all([birthdayOf(P02), birthdayOf(P01)])).resolves.toStrictEqual([
      first,
      [ODD_BIRTHDAY],
    ]);
  });

  it('[STA-33] [STA-44] [CL-SEN-17] corrects a consolidated game on a manual refetch of that game only, the correction listed first', async () => {
    await insertPlayer(db, { source: 'p01' });
    await games(LAST_SEASON);
    await lastSeasonBoxScores();
    await run();
    const [first = NO_LINE, second = NO_LINE] = await linesOf(P01);
    for (const line of [first, second]) {
      fake.correctBoxScore({
        game: line.ref,
        player: 'p01',
        counts: { assists: (line.assists ?? 0) + 1 },
      });
    }
    log.length = 0;
    await refetch(first.gameId);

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
        gameId: first.gameId,
        element: 'assists',
        oldValue: first.assists,
        newValue: (first.assists ?? 0) + 1,
        origin: 'manual_refetch',
      },
    ]);
    expect(hooksCalled('cases').at(0)).toStrictEqual({
      hook: 'cases',
      changes: [
        {
          cause: 'stats_correction',
          scope: { kind: 'statistics_update', playerIds: [P01], gameIds: [first.gameId] },
        },
        {
          cause: 'new_cases',
          scope: { kind: 'statistics_update', playerIds: [P01], gameIds: [first.gameId] },
        },
      ],
    });
  });

  it("[STA-42] [STA-44] [CL-STA-25] keeps the season's version through a manual refetch of one of his games, so that a player mapped since its read gets his whole season, then his history", async () => {
    await insertPlayer(db, { source: 'p01' });
    await games(LAST_SEASON);
    await lastSeasonBoxScores();
    await run();
    clock.advance(MINUTE);
    await insertPlayer(db, { source: 'p02' });
    clock.advance(MINUTE);
    const [firstOfP02 = ''] = await sourceGamesOfP02();
    const [game] = await db
      .select({ id: gameRows.id })
      .from(gameRows)
      .where(eq(gameRows.sourceGameRef, firstOfP02));
    await refetch(game?.id ?? 0);
    log.length = 0;
    await run();
    const kept = await boxScoreVersion();
    const historyAtRefetch = hooksCalled('history');
    await lastSeasonBoxScores();
    await run();

    expect([kept, historyAtRefetch, hooksCalled('history')]).toStrictEqual([
      [{ version: 'season_box_scores 2025-26 r1', fetchedAt: new Date(NOW) }],
      [],
      [{ hook: 'history', playerId: P02 }],
    ]);
    const stored = await linesOf(P02);
    expect(stored.map(({ ref }) => ref).toSorted(byCodeUnits)).toStrictEqual(
      await sourceGamesOfP02(),
    );
    expect(stored.length).toBeGreaterThan(1);
  });

  it('[STA-42] [CL-STA-30] moves the stored version with each read of a changed file, so that the next read sends it and finds the file not modified', async () => {
    const exchanges: (string | null)[] = [];
    const recording: StatsSource = {
      ...fake,
      getSeasonBoxScores: async (ctx, request) => {
        const outcome = await fake.getSeasonBoxScores(ctx, request);
        exchanges.push(request.knownVersion, outcome.ok ? outcome.value.kind : null);
        return outcome;
      },
    };
    const readLastSeason = async () => {
      clock.advance(MINUTE);
      await lastSeasonBoxScores();
      return run(recording);
    };
    await insertPlayer(db, { source: 'p01' });
    await games(LAST_SEASON);
    await readLastSeason();
    const [first = NO_LINE] = await linesOf(P01);
    fake.correctBoxScore({ game: first.ref, player: 'p01', counts: { assists: 99 } });
    await readLastSeason();
    await readLastSeason();

    const [r1, r2] = ['season_box_scores 2025-26 r1', 'season_box_scores 2025-26 r2'];
    // The version that each read sent, then the kind of its answer.
    expect(exchanges).toStrictEqual([null, 'read', r1, 'read', r2, 'not_modified']);
    await expect(boxScoreVersion()).resolves.toStrictEqual([
      { version: r2, fetchedAt: new Date(NOW + 2 * MINUTE) },
    ]);
  });

  it('[STA-44] [STA-34] [CL-SEN-17] stores on a manual refetch of one game the line of a player whom the read of his season gave none, a new line and no correction', async () => {
    await insertPlayer(db, { source: 'p01' });
    await insertPlayer(db, { source: 'p02' });
    await games(LAST_SEASON);
    await run();
    clock.advance(MINUTE);
    const withoutP02: StatsSource = {
      ...fake,
      getSeasonBoxScores: async (ctx, request) => {
        const outcome = await fake.getSeasonBoxScores(ctx, request);
        if (!outcome.ok || outcome.value.kind === 'not_modified') {
          return outcome;
        }
        const data = outcome.value.data.filter(({ player }) => player !== 'p02');
        return { ...outcome, value: { ...outcome.value, data } };
      },
    };
    await lastSeasonBoxScores();
    await run(withoutP02);
    const before = await linesOf(P02);
    const [firstOfP02 = ''] = await sourceGamesOfP02();
    const [game] = await db
      .select({ id: gameRows.id })
      .from(gameRows)
      .where(eq(gameRows.sourceGameRef, firstOfP02));
    await refetch(game?.id ?? 0);

    await expect(run()).resolves.toStrictEqual(ok({ processed: 1, drained: true }));
    expect(before).toStrictEqual([]);
    await expect(linesOf(P02)).resolves.toMatchObject([{ ref: firstOfP02 }]);
    expect(casesOf('stats_correction')).toStrictEqual([]);
  });

  it('[STA-32] changes the baseline of the games that a read of the schedule modified', async () => {
    await insertPlayer(db, { source: 'p01' });
    await games(CURRENT_SEASON);
    await run();
    log.length = 0;
    let moved: SourceGame | undefined;
    const rescheduled: StatsSource = {
      ...fake,
      getSeasonGames: async (ctx, request) => {
        const outcome = await fake.getSeasonGames(ctx, request);
        if (!outcome.ok || outcome.value.kind === 'not_modified') {
          return outcome;
        }
        const { data } = outcome.value;
        moved = data.games.find(({ status }) => status === 'scheduled');
        const later = (game: SourceGame) =>
          game === moved ? { ...game, tipOff: toEpochMs(game.tipOff + HOUR) } : game;
        const value = {
          ...outcome.value,
          data: { ...data, games: data.games.map((game) => later(game)) },
        };
        return { ...outcome, value };
      },
    };
    await games(CURRENT_SEASON, true);

    await expect(run(rescheduled)).resolves.toStrictEqual(ok({ processed: 1, drained: true }));
    const [movedRow] = await db
      .select({ id: gameRows.id })
      .from(gameRows)
      .where(eq(gameRows.sourceGameRef, moved?.game ?? ''));
    expect(casesOf('baseline_updated')).toStrictEqual([
      {
        cause: 'baseline_updated',
        scope: { kind: 'statistics_update', playerIds: [P01], gameIds: [movedRow?.id] },
      },
    ]);
  });

  it('[STA-03] [JOU-10] searches again the candidates of a mapping to establish once a directory is stored', async () => {
    await insertPlayer(db, { source: 'p02' });
    const reopened = await db.transaction(async (tx) => changeMapping(tx, { playerId: P02 }));
    await games(LAST_SEASON);
    await queue.enqueue(db, {
      kind: 'season_players',
      season: LAST_SEASON,
      isManualRefetch: false,
      priority: 3,
    });

    await expect(run()).resolves.toStrictEqual(ok({ processed: 2, drained: true }));
    expect(reopened).toMatchObject({ ok: true, value: { candidates: [] } });
    await expect(
      db
        .select({ ref: mappingCandidates.sourcePlayerRef })
        .from(mappingCandidates)
        .innerJoin(statsSourceMappings, eq(statsSourceMappings.id, mappingCandidates.mappingId))
        .where(eq(statsSourceMappings.playerId, P02))
        .orderBy(asc(mappingCandidates.sourcePlayerRef)),
    ).resolves.toStrictEqual([{ ref: 'p02' }, { ref: 'p03' }]);
  });

  it('[CL-JOU-03] [JOU-13] calls the team history hook for a player whose first game voids his entered change', async () => {
    await insertPlayer(db, { source: 'p01', overrides: { addedAt: new Date(FOLLOWED_SINCE) } });
    await games(LAST_SEASON);
    await run();
    const [first, second] = [await teamOf('1'), await teamOf('2')];
    await db.insert(playerTeamChanges).values({
      playerId: P01,
      changedAt: new Date(FOLLOWED_SINCE + DAY),
      previousTeamId: first,
      newTeamId: second,
      origin: 'entered',
    });
    await db
      .update(followedPlayers)
      .set({ currentTeamId: second })
      .where(eq(followedPlayers.id, P01));
    log.length = 0;
    await lastSeasonBoxScores();

    await expect(run()).resolves.toStrictEqual(ok({ processed: 1, drained: true }));
    expect(hooksCalled('team')).toStrictEqual([{ hook: 'team', playerId: P01 }]);
  });

  it('[CL-JOU-03] [STA-34] calls the team history hook for a player whose line a manual refetch moves to the other team', async () => {
    await insertPlayer(db, { source: 'p01' });
    await games(LAST_SEASON);
    await lastSeasonBoxScores();
    await run();
    const [first] = await linesOf(P01);
    const swapped: StatsSource = {
      ...fake,
      getSeasonBoxScores: async (ctx, request) => {
        const outcome = await fake.getSeasonBoxScores(ctx, request);
        if (!outcome.ok || outcome.value.kind === 'not_modified') {
          return outcome;
        }
        const data = outcome.value.data.map((line) =>
          line.game === first?.ref && line.player === 'p01'
            ? { ...line, team: line.opponent, opponent: line.team, isHome: !line.isHome }
            : line,
        );
        return { ...outcome, value: { ...outcome.value, data } };
      },
    };
    log.length = 0;
    await refetch(first?.gameId ?? 0);

    await expect(run(swapped)).resolves.toStrictEqual(ok({ processed: 1, drained: true }));
    await expect(
      db
        .select({ element: statCorrections.element })
        .from(statCorrections)
        .where(eq(statCorrections.element, 'team')),
    ).resolves.toStrictEqual([{ element: 'team' }]);
    expect(hooksCalled('team')).toStrictEqual([{ hook: 'team', playerId: P01 }]);
  });
});
