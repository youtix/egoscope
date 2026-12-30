import { and, asc, eq, ne } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  boxScores,
  createTestDatabase,
  games as gameRows,
  parameterOverrides,
  playerIndicators,
  statsSourceVersions,
  taskRuns,
} from '@/lib/db';
import { ok } from '@/lib/result';
import { createFakeStatsSource } from '@/lib/stats-source';
import { DATABASE_TEST_TIMEOUT_MS, insertPlayer, leaguePlayerId } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import type { CasesChanges, FetchQueueHooks } from './types';
import type { Database } from '@/lib/db';
import type { FakeStatsSource, Season } from '@/lib/stats-source';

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
const FIRST_COVERED_SEASON = '2024-25';
const LAST_SEASON = '2025-26';
const CURRENT_SEASON = '2026-27';
// The owner's zone, UTC-11: west of every zone that another owner, UTC or the US Eastern
// date of the games would give, so that its day is the 29th when theirs is the 30th.
const OWNER_ZONE = 'Pacific/Pago_Pago';
// 23:30 on 29 November 2025 in the owner's zone, 30 days after the US date of
// 2025-26:r04:h4, a final game without box scores: its sheets are still awaited until his
// day ends, more than 30 days after it (games.boxScoreUnavailableAfterDays).
const OWNER_DAY_BEFORE = toEpochMs(Date.UTC(2025, 10, 30, 10, 30));
const P01 = leaguePlayerId('p01');
const P03 = leaguePlayerId('p03');
const P08 = leaguePlayerId('p08');

/** One call of the cases hook, with what it was given. */
type HookCall = Readonly<{ hook: 'cases'; changes: CasesChanges }>;

const byCodeUnits = (left: string, right: string): number => (left < right ? -1 : 1);

/** A hook's acceptance, once the event loop turned, as a hook that writes would answer. */
async function accepted() {
  await Promise.resolve();
  return ok(undefined);
}

/** Hooks that record each call of the cases hook in `log` and accept every call. */
function spying(log: HookCall[]): FetchQueueHooks {
  return {
    onCasesChanged: async (_tx, changes) => {
      log.push({ hook: 'cases', changes });
      return accepted();
    },
    onTeamHistoryChanged: async () => accepted(),
    onHistoryStored: async () => accepted(),
  };
}

/** The fetch queue, over a fresh fake of the runtime cache. */
async function load() {
  vi.resetModules();
  vi.stubEnv('EGOSCOPE_FAKES', 'runtime-cache');
  vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_fetch_derive');
  return import('./fetch-queue');
}

describe('the derivations of a fetch unit', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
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

  const run = async () =>
    queue.processFetchQueue(
      {
        db,
        source: fake,
        deadline: toEpochMs(clock.now() + DAY),
        signal: spinGuard(),
        taskRunId,
      },
      spying(log),
    );
  const games = async (season: Season) =>
    queue.enqueue(db, { kind: 'season_games', season, isManualRefetch: false, priority: 2 });
  const seasonUnit =
    (kind: 'season_box_scores' | 'season_players') =>
    async (season: Season, priority: 3 | 5 = 3) =>
      queue.enqueue(db, { kind, season, isManualRefetch: false, priority });
  const boxScoresOf = seasonUnit('season_box_scores');
  const directoryOf = seasonUnit('season_players');
  const newCases = () =>
    log.flatMap(({ changes }) => changes.filter((change) => change.cause === 'new_cases'));
  /** A player's first NBA game as his indicators give it, and when they were computed. */
  const indicatorsOf = async (playerId: string) =>
    db
      .select({
        id: playerIndicators.firstNbaGameId,
        on: playerIndicators.firstNbaGameOn,
        computedAt: playerIndicators.computedAt,
      })
      .from(playerIndicators)
      .where(eq(playerIndicators.playerId, playerId));
  /** A player's lines that hold data, by scheduled start. */
  const linesOf = async (playerId: string) =>
    db
      .select({ gameId: gameRows.id, ref: gameRows.sourceGameRef })
      .from(boxScores)
      .innerJoin(gameRows, eq(gameRows.id, boxScores.gameId))
      .where(and(eq(boxScores.playerId, playerId), ne(boxScores.status, 'unavailable')))
      .orderBy(asc(gameRows.scheduledStartAt));
  /** The games of p03's placeholders of an unavailable sheet, by their source references. */
  const unavailableOfP03 = async () => {
    const rows = await db
      .select({ ref: gameRows.sourceGameRef })
      .from(boxScores)
      .innerJoin(gameRows, eq(gameRows.id, boxScores.gameId))
      .where(and(eq(boxScores.playerId, P03), eq(boxScores.status, 'unavailable')))
      .orderBy(asc(gameRows.sourceGameRef));
    return rows.map(({ ref }) => ref);
  };
  /** The games p08 played, by the source's file of the last season read whole. */
  const sourceGamesOfP08 = async () => {
    const call = { deadline: toEpochMs(clock.now() + HOUR), signal: new AbortController().signal };
    const read = { season: LAST_SEASON, players: ['p08'], knownVersion: null };
    const outcome = await fake.getSeasonBoxScores(call, read);
    const lines = outcome.ok && outcome.value.kind === 'read' ? outcome.value.data : [];
    return lines
      .filter((line) => line.player === 'p08' && !line.didNotPlay)
      .map((line) => line.game)
      .toSorted(byCodeUnits);
  };

  it("[STA-35] [CL-SEN-17] marks unavailable a followed player's missing sheet and hands its new case with the unit's own", async () => {
    await insertPlayer(db, { source: 'p03' });
    await games(LAST_SEASON);
    await boxScoresOf(LAST_SEASON);
    await run();
    const rowsOfP03 = await db
      .select({ gameId: boxScores.gameId, ref: gameRows.sourceGameRef, status: boxScores.status })
      .from(boxScores)
      .innerJoin(gameRows, eq(gameRows.id, boxScores.gameId))
      .where(eq(boxScores.playerId, P03))
      .orderBy(asc(boxScores.gameId));

    expect(
      rowsOfP03.filter(({ status }) => status === 'unavailable').map(({ ref }) => ref),
    ).toStrictEqual(['2025-26:r04:h4']);
    expect(newCases()).toStrictEqual([
      {
        cause: 'new_cases',
        scope: {
          kind: 'statistics_update',
          playerIds: [P03],
          gameIds: rowsOfP03.map(({ gameId }) => gameId),
        },
      },
    ]);
  });

  it('[CL-SEN-17] [STA-33] hands the cases that consolidating a game past its correction window changes, consolidated at the run instant', async () => {
    await insertPlayer(db, { source: 'p01' });
    await games(LAST_SEASON);
    await boxScoresOf(LAST_SEASON);
    await run();
    // His line of a game read before its correction window ended, incomplete then.
    const [{ gameId } = { gameId: 0 }] = await linesOf(P01);
    await db.update(gameRows).set({ consolidatedAt: null }).where(eq(gameRows.id, gameId));
    await db
      .update(boxScores)
      .set({ status: 'incomplete' })
      .where(and(eq(boxScores.gameId, gameId), eq(boxScores.playerId, P01)));
    log.length = 0;
    await directoryOf('2024-25', 5);

    await expect(run()).resolves.toStrictEqual(ok({ processed: 1, drained: true }));
    expect(log).toStrictEqual([
      {
        hook: 'cases',
        changes: [
          {
            cause: 'new_cases',
            scope: { kind: 'statistics_update', playerIds: [P01], gameIds: [gameId] },
          },
        ],
      },
    ]);
    // Consolidated at the instant of the run that read it.
    await expect(
      db.select({ at: gameRows.consolidatedAt }).from(gameRows).where(eq(gameRows.id, gameId)),
    ).resolves.toStrictEqual([{ at: new Date(NOW) }]);
  });

  it("[CL-STA-12] [STA-47] refreshes the first NBA game once a past season's directory lists the player", async () => {
    await insertPlayer(db, { source: 'p01' });
    await games(LAST_SEASON);
    await boxScoresOf(LAST_SEASON);
    await run();
    const before = await indicatorsOf(P01);
    const [{ gameId } = { gameId: 0 }] = await linesOf(P01);
    clock.advance(MINUTE);
    await directoryOf('2024-25', 5);
    await run();

    expect(before).toStrictEqual([{ id: gameId, on: '2025-10-21', computedAt: new Date(NOW) }]);
    // His earliest listed season is now the source's first covered one: "date unknown".
    await expect(indicatorsOf(P01)).resolves.toStrictEqual([
      { id: null, on: null, computedAt: new Date(NOW + MINUTE) },
    ]);
  });

  it("[CL-STA-12] [STA-47] gives no first NBA game to a player whose stored lines start in the source's first covered season", async () => {
    await insertPlayer(db, { source: 'p01' });
    await games(FIRST_COVERED_SEASON);
    await boxScoresOf(FIRST_COVERED_SEASON, 5);
    await games(LAST_SEASON);
    await boxScoresOf(LAST_SEASON);
    await run();
    const [first] = await linesOf(P01);

    // His first stored game, of 22 October 2024, may not be his first NBA game.
    expect(first?.ref.startsWith(FIRST_COVERED_SEASON)).toBe(true);
    await expect(indicatorsOf(P01)).resolves.toStrictEqual([
      { id: null, on: null, computedAt: new Date(NOW) },
    ]);
  });

  it("[STA-35] [CL-STA-11] counts the delay of a missing sheet in the owner's days, those of display.timeZone", async () => {
    await db
      .insert(parameterOverrides)
      .values({ parameterKey: 'display.timeZone', value: OWNER_ZONE });
    clock.advance(OWNER_DAY_BEFORE - NOW);
    await insertPlayer(db, { source: 'p03' });
    await games(LAST_SEASON);
    await boxScoresOf(LAST_SEASON);
    await run();
    const before = await unavailableOfP03();
    clock.advance(HOUR);
    await directoryOf(FIRST_COVERED_SEASON, 5);
    await run();

    expect([before, await unavailableOfP03()]).toStrictEqual([[], ['2025-26:r04:h4']]);
  });

  it('[CL-STA-12] [STA-44] [CL-STA-30] reads the whole file on a manual refetch of one game that is its season first answer, so that the first NBA game never comes from a later season', async () => {
    // Listed in the last season, where his first games are, then in the current one.
    await insertPlayer(db, { source: 'p08' });
    await games(LAST_SEASON);
    await games(CURRENT_SEASON);
    await directoryOf(LAST_SEASON);
    await boxScoresOf(CURRENT_SEASON);
    await run();
    const before = await indicatorsOf(P08);
    const [firstOfP08 = ''] = await sourceGamesOfP08();
    const [game = { id: 0 }] = await db
      .select({ id: gameRows.id })
      .from(gameRows)
      .where(eq(gameRows.sourceGameRef, firstOfP08));
    clock.advance(MINUTE);
    await queue.enqueue(db, {
      kind: 'season_box_scores',
      season: LAST_SEASON,
      gameId: game.id,
      isManualRefetch: true,
      priority: 1,
    });
    await run();
    const stored = await linesOf(P08);
    const first = stored.find(({ ref }) => ref.startsWith(LAST_SEASON));

    expect([before, await indicatorsOf(P08)]).toStrictEqual([
      [{ id: null, on: null, computedAt: new Date(NOW) }],
      [{ id: first?.gameId, on: '2025-10-21', computedAt: new Date(NOW + MINUTE) }],
    ]);
    await expect(
      db
        .select({ season: statsSourceVersions.season, version: statsSourceVersions.version })
        .from(statsSourceVersions)
        .where(eq(statsSourceVersions.resource, 'season_box_scores'))
        .orderBy(asc(statsSourceVersions.season)),
    ).resolves.toStrictEqual([
      { season: LAST_SEASON, version: 'season_box_scores 2025-26 r1' },
      { season: CURRENT_SEASON, version: 'season_box_scores 2026-27 r1' },
    ]);
    expect(
      stored
        .map(({ ref }) => ref)
        .filter((ref) => ref.startsWith(LAST_SEASON))
        .toSorted(byCodeUnits),
    ).toStrictEqual(await sourceGamesOfP08());
  });

  it('[STA-46] [STA-47] refreshes the indicators after a stored player file, and runs no derivation for a file not modified', async () => {
    const records = async () =>
      queue.enqueue(db, { kind: 'player_records', isManualRefetch: false, priority: 3 });
    await insertPlayer(db, { source: 'p01' });
    await games(LAST_SEASON);
    await boxScoresOf(LAST_SEASON);
    await run();
    clock.advance(MINUTE);
    await records();
    await run();
    const stored = await indicatorsOf(P01);
    clock.advance(MINUTE);
    await records();
    await run();

    expect(stored).toMatchObject([{ computedAt: new Date(NOW + MINUTE) }]);
    await expect(indicatorsOf(P01)).resolves.toMatchObject([
      { computedAt: new Date(NOW + MINUTE) },
    ]);
  });

  it('[STA-46] [STA-47] runs no derivation after a schedule or a directory not modified', async () => {
    await insertPlayer(db, { source: 'p01' });
    await games(LAST_SEASON);
    await boxScoresOf(LAST_SEASON);
    await directoryOf(LAST_SEASON, 5);
    await run();
    clock.advance(MINUTE);
    await games(LAST_SEASON);
    await run();
    const afterSchedule = await indicatorsOf(P01);
    clock.advance(MINUTE);
    await directoryOf(LAST_SEASON, 5);

    await expect(run()).resolves.toStrictEqual(ok({ processed: 1, drained: true }));
    expect(afterSchedule).toMatchObject([{ computedAt: new Date(NOW) }]);
    await expect(indicatorsOf(P01)).resolves.toMatchObject([{ computedAt: new Date(NOW) }]);
  });
});
