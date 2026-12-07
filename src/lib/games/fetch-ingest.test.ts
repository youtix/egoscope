import { and, asc, eq, ne } from 'drizzle-orm';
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

  const run = async (source: StatsSource = fake) =>
    queue.processFetchQueue(
      {
        db,
        source,
        deadline: toEpochMs(clock.now() + DAY),
        signal: new AbortController().signal,
        taskRunId,
      },
      spying(log),
    );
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
  const birthdayOfP02 = async () =>
    db
      .select({
        birthdayMonth: followedPlayers.birthdayMonth,
        birthdayDay: followedPlayers.birthdayDay,
        birthdayOrigin: followedPlayers.birthdayOrigin,
      })
      .from(followedPlayers)
      .where(eq(followedPlayers.id, P02));
  /** A player's lines that hold data, in the order of the games. */
  const linesOf = async (playerId: string) =>
    db
      .select({ gameId: gameRows.id, ref: gameRows.sourceGameRef, assists: boxScores.assists })
      .from(boxScores)
      .innerJoin(gameRows, eq(gameRows.id, boxScores.gameId))
      .where(and(eq(boxScores.playerId, playerId), ne(boxScores.status, 'unavailable')))
      .orderBy(asc(gameRows.id));
  /** The games of a player's lines in the source's file of the last season, read whole. */
  const sourceGamesOf = async (ref: string) => {
    const call = { deadline: toEpochMs(clock.now() + HOUR), signal: new AbortController().signal };
    const read = { season: LAST_SEASON, players: [ref], knownVersion: null };
    const outcome = await fake.getSeasonBoxScores(call, read);
    const lines = outcome.ok && outcome.value.kind === 'read' ? outcome.value.data : [];
    return lines
      .filter((line) => line.player === ref)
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

  it("[STA-42] [STA-44] keeps the season's version through a manual refetch of one of his games, so that a player mapped before it gets his whole season", async () => {
    await insertPlayer(db, { source: 'p01' });
    await games(LAST_SEASON);
    await lastSeasonBoxScores();
    await run();
    clock.advance(MINUTE);
    await insertPlayer(db, { source: 'p02' });
    clock.advance(MINUTE);
    const [firstOfP02 = ''] = await sourceGamesOf('p02');
    const [game] = await db
      .select({ id: gameRows.id })
      .from(gameRows)
      .where(eq(gameRows.sourceGameRef, firstOfP02));
    await refetch(game?.id ?? 0);
    await run();
    const kept = await boxScoreVersion();
    await lastSeasonBoxScores();
    await run();

    expect(kept).toStrictEqual([
      { version: 'season_box_scores 2025-26 r1', fetchedAt: new Date(NOW) },
    ]);
    const stored = await linesOf(P02);
    expect(stored.map(({ ref }) => ref).toSorted(byCodeUnits)).toStrictEqual(
      await sourceGamesOf('p02'),
    );
    expect(stored.length).toBeGreaterThan(1);
  });

  it('[STA-44] [CL-STA-30] writes the row of a season with no version when a manual refetch of one game is its first answer, and reads the whole file next', async () => {
    await insertPlayer(db, { source: 'p01' });
    await games(LAST_SEASON);
    await run();
    const [game] = await db
      .select({ id: gameRows.id })
      .from(gameRows)
      .where(eq(gameRows.season, LAST_SEASON))
      .orderBy(asc(gameRows.id))
      .limit(1);
    await refetch(game?.id ?? 0);
    await run();
    const first = await boxScoreVersion();
    clock.advance(MINUTE);
    await lastSeasonBoxScores();
    await run();

    expect(first).toStrictEqual([{ version: null, fetchedAt: new Date(NOW) }]);
    await expect(boxScoreVersion()).resolves.toStrictEqual([
      { version: 'season_box_scores 2025-26 r1', fetchedAt: new Date(NOW + MINUTE) },
    ]);
    const stored = await linesOf(P01);
    expect(stored.map(({ ref }) => ref).toSorted(byCodeUnits)).toStrictEqual(
      await sourceGamesOf('p01'),
    );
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
