import { asc, eq, inArray } from 'drizzle-orm';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { requestDerivation } from '@/lib/calendar-events';
import {
  boxScores,
  calendarDerivationRequests,
  cases,
  createTestDatabase,
  followedPlayers,
  games,
  playerIndicators,
  recalculationJobs,
  statCorrections,
  taskRuns,
} from '@/lib/db';
import { baselineInputs } from '@/lib/games';
import { err } from '@/lib/result';
import {
  getProfile,
  isRecalculating,
  paramsInForce,
  requestFullRecalculation,
  verdictHistory,
} from '@/lib/sensitivity';
import { createFakeStatsSource } from '@/lib/stats-source';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertBoxScores,
  insertEventSource,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertLeagueSeason,
  insertPlayer,
  insertRequest,
  insertUnmappedPlayer,
  leaguePlayerId,
  MEDIA_STORM,
  setOwnerParam,
} from '@/lib/testing';
import { installFakeClock, now, toEpochMs } from '@/lib/time';
import { todoList } from '@/lib/todo';

import { fetchQueueHooks } from './fetch-hooks';
import { runRecalculation } from './recalculation';
import { runStatisticsUpdate } from './statistics-update';
import { endStatisticsUpdate } from './statistics-update-end';

import type { Database } from '@/lib/db';
import type { ChunkOutcome, TaskContext } from '@/lib/scheduler';
import type { FakeStatsSource, StatsSource, StatsSourceAccess } from '@/lib/stats-source';
import type { EpochMs } from '@/lib/time';
import type { TaskKey } from '@/lib/wake-plan';

// The source that the handler asks for, which each test serves.
const holder = vi.hoisted(() => ({ source: null as StatsSource | null }));
vi.mock(import('@/lib/stats-source'), async (importOriginal) => ({
  ...(await importOriginal()),
  statsSource: vi.fn((): StatsSourceAccess =>
    holder.source === null
      ? { ok: false, error: { kind: 'not_configured' } }
      : { ok: true, source: holder.source },
  ),
}));

// The derivation request, which a test may make refuse once.
vi.mock(import('@/lib/calendar-events'), async (importOriginal) => {
  const original = await importOriginal();
  return { ...original, requestDerivation: vi.fn(original.requestDerivation) };
});

const DAY_MS = 86_400_000;
const nov = (day: number, hour: number) => toEpochMs(Date.UTC(2026, 10, day, hour));
const PASS = '6c1d7a2e-3b48-4f95-8e07-1a9c5d2b7f30';
const SEASON = '2026-27';
const PREVIOUS_SEASON = '2025-26';
// His game of 7 November 2026, the last one played of the fake league.
const LAST_ROUND = '2026-27:r07';
const LAST_GAME = '2026-27:r07:h1';
const OPEN_GAME = '2026-27:r05:h1';
// The last game of the season before, by its start then its identifier.
const ENDING_GAME = '2025-26:r10:h3';
const CASTELL = leaguePlayerId('p03');
const VARGA = leaguePlayerId('p01');
const SUCCEEDED = { kind: 'done', result: 'succeeded' } as const;
// More chunks than any run of these tests has: a run without end fails instead of spinning.
const MAX_CHUNKS = 5;
const OUTAGE_CALLS = 60;

/** A database of the test's own, and what sets its clock. */
type World = Readonly<{ db: Database; moveTo: (instant: EpochMs) => void }>;

/** An empty world on 7 November 2026 at 15:00 in Paris. */
async function world(): Promise<World> {
  let at = nov(7, 14);
  onTestFinished(installFakeClock({ now: () => at }));
  onTestFinished(() => {
    holder.source = null;
  });
  const database = await createTestDatabase();
  onTestFinished(database.close);
  const moveTo = (instant: EpochMs) => {
    at = instant;
  };
  return { db: database.db, moveTo };
}

/** A number close to `value`, whatever the last bits of the sums. */
const about = (value: number): unknown => expect.closeTo(value, 9);

/** The context of a running run of `task`, due now, before its first chunk. */
async function contextOf(db: Database, task: TaskKey): Promise<TaskContext> {
  const startedAt = new Date(now());
  const [run] = await db
    .insert(taskRuns)
    .values({ taskKey: task, trigger: 'scheduled', dueAt: startedAt, startedAt, passId: PASS })
    .returning({ id: taskRuns.id });
  return {
    db,
    now: now(),
    budget: { endsAt: toEpochMs(now() + DAY_MS) },
    passId: PASS,
    cursor: null,
    trigger: 'scheduled',
    runId: run?.id ?? 0,
  };
}

const HANDLERS = {
  'statistics-update': runStatisticsUpdate,
  recalculation: runRecalculation,
} as const;

/** Works a run of `task` chunk by chunk to its end at `instant`, and ends its row as a pass does. */
async function runAt(
  { db, moveTo }: World,
  instant: EpochMs,
  task: keyof typeof HANDLERS,
): Promise<ChunkOutcome> {
  moveTo(instant);
  const run = HANDLERS[task];
  const context = await contextOf(db, task);
  let outcome = await run(context);
  for (let chunk = 1; outcome.kind === 'more' && chunk < MAX_CHUNKS; chunk += 1) {
    outcome = await run({ ...context, cursor: outcome.cursor });
  }
  const result = outcome.kind === 'done' ? outcome.result : ('interrupted' as const);
  const ended = { finishedAt: new Date(now()), result };
  await db.update(taskRuns).set(ended).where(eq(taskRuns.id, context.runId));
  return outcome;
}

const updateAt = async (here: World, at: EpochMs) => runAt(here, at, 'statistics-update');
const recalculateAt = async (here: World, at: EpochMs) => runAt(here, at, 'recalculation');

/** What a test takes away from the fake's season in progress, and his lines that it holds back. */
type Withheld = Readonly<{ isLastRoundPlayed: boolean; missed?: readonly string[] }>;

/** `fake`, its last round still scheduled and without lines unless played, and without the lines of `missed`. */
function answering(
  fake: FakeStatsSource,
  { isLastRoundPlayed, missed = [] }: Withheld,
): StatsSource {
  const version = isLastRoundPlayed ? 'after' : 'before';
  const isPlayed = (game: string) => isLastRoundPlayed || !game.startsWith(LAST_ROUND);
  return {
    ...fake,
    getSeasonGames: async (ctx, request) => {
      const read = await fake.getSeasonGames(ctx, { ...request, knownVersion: null });
      if (!read.ok || read.value.kind !== 'read') {
        return read;
      }
      const listed = read.value.data.games.map((game) =>
        isPlayed(game.game)
          ? game
          : ({ ...game, status: 'scheduled', score: null, overtimes: null } as const),
      );
      const data = { ...read.value.data, games: listed };
      return { ...read, value: { ...read.value, version, data } };
    },
    getSeasonBoxScores: async (ctx, request) => {
      const read = await fake.getSeasonBoxScores(ctx, { ...request, knownVersion: null });
      if (!read.ok || read.value.kind !== 'read') {
        return read;
      }
      const data = read.value.data.filter(({ game }) => isPlayed(game) && !missed.includes(game));
      const sidesWithLines = read.value.sidesWithLines.filter(({ game }) => isPlayed(game));
      return { ...read, value: { ...read.value, version, data, sidesWithLines } };
    },
  };
}

/** Writes his historical storms on `days`, and measures their cases on what is stored. */
async function insertStorms(db: Database, days: readonly string[]): Promise<void> {
  const types = [{ eventTypeId: MEDIA_STORM, startOn: '2026-10-20', endOn: '2026-11-06' }];
  const request = await insertRequest(db, { playerId: VARGA, types });
  const imported = await insertImport(db, { request, covered: types });
  for (const day of days) {
    const event = await insertHistoricalEvent(db, {
      playerId: VARGA,
      originImportId: imported.id,
      overrides: { referenceDateOn: day, createdAt: new Date(now()) },
    });
    await insertEventSource(db, {
      playerEventId: event.id,
      overrides: { publicationDateOn: day },
    });
  }
  await db.transaction(async (tx) => requestFullRecalculation(tx, 'recalculation'));
}

/** What the recalculation left of his storms: his cases by game, and his profile. */
async function storms(db: Database) {
  const measured = await db
    .select({
      game: games.sourceGameRef,
      index: cases.performanceIndex,
      baseline: cases.baselineStatus,
      gameCount: cases.baselineGameCount,
      mean: cases.baselineMean,
      gap: cases.normalizedGap,
    })
    .from(cases)
    .innerJoin(games, eq(games.id, cases.measuredGameId))
    .orderBy(asc(games.scheduledStartAt));
  const profile = await getProfile(db, { playerId: VARGA, eventTypeId: MEDIA_STORM });
  return {
    cases: measured,
    meanGap: profile?.values.gaps.meanGap,
    signalToNoise: profile?.values.gaps.signalToNoise,
    verdict: profile?.values.verdict,
    history: profile === null ? [] : await verdictHistory(db, { profileId: profile.id }),
  };
}

/** A job that the update records for the cases of `playerIds` in `refs`, as `pendingJobs` gives it. */
const job = (cause: string, playerIds: readonly string[], refs: readonly string[]) => ({
  cause,
  scope: 'statistics_update',
  playerIds,
  games: refs,
});

/** When the game `ref` was consolidated, null while it is not. */
async function consolidatedAt(db: Database, ref: string): Promise<Date | null | undefined> {
  const [game] = await db.select().from(games).where(eq(games.sourceGameRef, ref));
  return game?.consolidatedAt;
}

/** Leaves his line of the game of 1 November incomplete, whose seven days end at 00:30 on the 9th. */
async function leaveIncomplete(db: Database): Promise<void> {
  const [game] = await db.select().from(games).where(eq(games.sourceGameRef, OPEN_GAME));
  await db
    .update(boxScores)
    .set({ status: 'incomplete', defensiveRebounds: null })
    .where(eq(boxScores.gameId, game?.id ?? 0));
}

const areStormsRecalculating = async (db: Database) => isRecalculating(db, VARGA, MEDIA_STORM);

/** The jobs waiting for the recalculation, in the order it takes them, their games by reference. */
async function pendingJobs(db: Database) {
  const listed = await db.select({ id: games.id, ref: games.sourceGameRef }).from(games);
  const refs = new Map(listed.map(({ id, ref }) => [id, ref]));
  const jobs = await db
    .select()
    .from(recalculationJobs)
    .where(eq(recalculationJobs.status, 'pending'))
    .orderBy(asc(recalculationJobs.id));
  return jobs.map(({ cause, scope, playerIds, gameIds }) => ({
    cause,
    scope,
    playerIds,
    games: gameIds?.map((id) => refs.get(id)),
  }));
}

describe('what the update changes in the statistics', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[CA-STA-10] [STA-33] [CL-SEN-16] replaces the defensive rebounds that the source corrects two days after the game, traces the old and the new value, recomputes the index and, once recalculated, his case', async () => {
    const here = await world();
    const { db } = here;
    const fake = createFakeStatsSource();
    holder.source = fake;
    await insertEventType(db);
    await setOwnerParam(db, 'games.minBaselineGames', 5);
    await insertPlayer(db, { source: 'p01' });
    await updateAt(here, nov(8, 14));
    await insertStorms(db, ['2026-11-06']);
    await recalculateAt(here, nov(8, 15));
    const line = async () => {
      const inputs = await baselineInputs(
        db,
        { playerId: VARGA, season: SEASON, phase: { regularSeasonAt: now() } },
        await paramsInForce(db),
      );
      const [stored] = await db
        .select({ rebounds: boxScores.defensiveRebounds, gameId: games.id })
        .from(boxScores)
        .innerJoin(games, eq(games.id, boxScores.gameId))
        .where(eq(games.sourceGameRef, LAST_GAME));
      const game = inputs.games.find(({ gameId }) => gameId === stored?.gameId);
      return { rebounds: stored?.rebounds, index: game?.performanceIndex };
    };
    const { cases: casesBefore } = await storms(db);
    const before = { line: await line(), cases: casesBefore };

    fake.correctBoxScore({ game: LAST_GAME, player: 'p01', counts: { defensiveRebounds: 11 } });
    await expect(updateAt(here, nov(10, 14))).resolves.toStrictEqual(SUCCEEDED);

    // Eight more defensive rebounds at 0.3 each over his 22:03, 22.05 minutes.
    const measured = { game: LAST_GAME, baseline: 'provisional', gameCount: 6 };
    const mean = about(0.532191276234);
    const oldIndex = about(1.3 / 22.05);
    const newIndex = about(3.7 / 22.05);
    expect({
      before,
      after: await line(),
      isRecalculating: await areStormsRecalculating(db),
    }).toStrictEqual({
      before: {
        line: { rebounds: 3, index: oldIndex },
        cases: [{ ...measured, index: oldIndex, mean, gap: about(-2.820423422845) }],
      },
      after: { rebounds: 11, index: newIndex },
      isRecalculating: true,
    });
    const correctedAt = new Date(nov(10, 14));
    const corrections = await db
      .select()
      .from(statCorrections)
      .where(eq(statCorrections.correctedAt, correctedAt));
    const traced = { playerId: VARGA, element: 'defensive_rebounds', oldValue: 3, newValue: 11 };
    expect(corrections).toMatchObject([{ ...traced, origin: 'correction_window' }]);
    await expect(pendingJobs(db)).resolves.toContainEqual(
      job('stats_correction', [VARGA], [LAST_GAME]),
    );

    await recalculateAt(here, nov(10, 15));
    const recalculated = await storms(db);
    expect({
      cases: recalculated.cases,
      isRecalculating: await areStormsRecalculating(db),
    }).toStrictEqual({
      cases: [{ ...measured, index: newIndex, mean, gap: about(-2.171728213429) }],
      isRecalculating: false,
    });
  });

  it('[CA-SEN-21] [CL-SEN-16] recomputes the provisional baseline, the gaps and the profile of the season in progress at his new game, the verdict that changes written with the cause baseline updated', async () => {
    const here = await world();
    const { db } = here;
    const fake = createFakeStatsSource();
    holder.source = answering(fake, { isLastRoundPlayed: false });
    await insertEventType(db);
    await setOwnerParam(db, 'games.minBaselineGames', 5);
    await setOwnerParam(db, 'sensitivity.minValidCases', 2);
    await insertPlayer(db, { source: 'p01' });
    await updateAt(here, nov(7, 14));
    // Before his games of 23 and 29 October, alike: the same index and the same baseline.
    await insertStorms(db, ['2026-10-22', '2026-10-28']);
    await recalculateAt(here, nov(7, 15));
    const before = await storms(db);

    holder.source = fake;
    await expect(updateAt(here, nov(8, 14))).resolves.toStrictEqual(SUCCEEDED);
    const jobs = await pendingJobs(db);
    const isPending = await areStormsRecalculating(db);
    await recalculateAt(here, nov(8, 15));

    const measuredIn = (game: string, baseline: object) => ({
      game,
      index: about(28.2 / 38.5),
      baseline: 'provisional',
      ...baseline,
    });
    const fiveOthers = { gameCount: 5, mean: about(0.492136024987), gap: about(1.579283331842) };
    const sixOthers = { gameCount: 6, mean: about(0.419939506839), gap: about(1.400465455941) };
    // Two equal gaps: the noise is the floor of the dispersion, 1, over the root of 2, and
    // the ratio falls below 2, the threshold of a possible effect.
    expect(before).toStrictEqual({
      cases: [measuredIn('2026-27:r02:h2', fiveOthers), measuredIn('2026-27:r04:h4', fiveOthers)],
      meanGap: about(1.579283331842),
      signalToNoise: about(1.579283331842 * Math.SQRT2),
      verdict: { level: 'possible', direction: 'increase' },
      history: [],
    });
    expect({ first: jobs[0], isPending }).toMatchObject({
      first: { cause: 'baseline_updated', scope: 'statistics_update', playerIds: [VARGA] },
      isPending: true,
    });
    expect(await storms(db)).toMatchObject({
      cases: [measuredIn('2026-27:r02:h2', sixOthers), measuredIn('2026-27:r04:h4', sixOthers)],
      meanGap: about(1.400465455941),
      signalToNoise: about(1.400465455941 * Math.SQRT2),
      verdict: { level: 'inconclusive', direction: null },
      history: [
        {
          changedAt: nov(8, 15),
          from: { verdict: { level: 'possible', direction: 'increase' } },
          to: { verdict: { level: 'inconclusive', direction: null } },
          cause: 'baseline_updated',
        },
      ],
    });
    await expect(areStormsRecalculating(db)).resolves.toBe(false);
  });

  it('[STA-33] [CL-SEN-16] consolidates the game whose correction window ends on a day when no file changed, with the job of its cases', async () => {
    const here = await world();
    const { db } = here;
    const fake = createFakeStatsSource();
    // One file gives the lines and the directory of a season, under one version, unlike the fake.
    holder.source = {
      ...fake,
      getSeasonPlayers: async (ctx, { season, knownVersion }) => {
        const known = knownVersion?.replace('season_box_scores', 'season_players') ?? null;
        return fake.getSeasonPlayers(ctx, { season, knownVersion: known });
      },
    };
    await insertPlayer(db, { source: 'p01' });
    // Two runs, after which every file that the update asks for is stored.
    await updateAt(here, nov(8, 14));
    await updateAt(here, nov(8, 15));
    await db.delete(recalculationJobs).where(eq(recalculationJobs.status, 'pending'));
    await leaveIncomplete(db);
    // Any answer that the queue stores computes his indicators again.
    const computed = db.select({ at: playerIndicators.computedAt }).from(playerIndicators);
    const before = { game: await consolidatedAt(db, OPEN_GAME), computed: await computed };

    await updateAt(here, nov(9, 14));

    const after = { game: await consolidatedAt(db, OPEN_GAME), computed: await computed };
    expect(before.game).toBeNull();
    expect(after).toStrictEqual({ game: new Date(nov(9, 14)), computed: before.computed });
    await expect(pendingJobs(db)).resolves.toStrictEqual([job('new_cases', [VARGA], [OPEN_GAME])]);
  });
});

/** The database of 9 November with two seasons stored: a line incomplete whose window has ended, its game and the last one of the season before to consolidate, and the game of 30 October 2025, between the teams of both players, without lines. */
async function unsettled(): Promise<Database> {
  const { db, moveTo } = await world();
  moveTo(nov(9, 14));
  await insertLeagueSeason(db, PREVIOUS_SEASON);
  await insertLeagueSeason(db, SEASON);
  await insertPlayer(db, { source: 'p01' });
  await insertPlayer(db, { source: 'p03' });
  for (const season of [PREVIOUS_SEASON, SEASON]) {
    await insertBoxScores(db, { playerId: VARGA, source: 'p01', season });
    await insertBoxScores(db, { playerId: CASTELL, source: 'p03', season });
  }
  const open = inArray(games.sourceGameRef, [OPEN_GAME, ENDING_GAME]);
  await db.update(games).set({ consolidatedAt: null }).where(open);
  await leaveIncomplete(db);
  return db;
}

describe('the final step of the update', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  const FINDING = { found: 'refresh', lastRefreshAt: null } as const;

  it('[STA-33] [STA-35] [CL-SEN-17] records one job per cause, new cases first, for the games consolidated and the box scores now unavailable together', async () => {
    const db = await unsettled();

    await expect(
      endStatisticsUpdate(await contextOf(db, 'statistics-update'), FINDING),
    ).resolves.toStrictEqual(SUCCEEDED);

    await expect(pendingJobs(db)).resolves.toStrictEqual([
      job('new_cases', [VARGA, CASTELL], [OPEN_GAME, '2025-26:r04:h4']),
      job('baseline_updated', [VARGA, CASTELL], [ENDING_GAME]),
    ]);
  });

  it('[STA-35] [CL-SEN-17] records the box scores now unavailable alone when no game is consolidated', async () => {
    const db = await unsettled();
    await db
      .update(games)
      .set({ consolidatedAt: new Date(now()) })
      .where(eq(games.status, 'final'));

    await endStatisticsUpdate(await contextOf(db, 'statistics-update'), FINDING);

    await expect(pendingJobs(db)).resolves.toStrictEqual([
      job('new_cases', [VARGA, CASTELL], ['2025-26:r04:h4']),
    ]);
  });

  const REFUSAL = err('not_calendar_derived' as const);

  it.each([
    [
      'recalculation',
      () => vi.spyOn(fetchQueueHooks, 'onCasesChanged').mockResolvedValueOnce(REFUSAL),
    ],
    ['derivation', () => vi.mocked(requestDerivation).mockResolvedValueOnce(REFUSAL)],
  ])(
    '[TRV-30] writes nothing of the step when its %s is refused, and throws',
    async (_, refuse) => {
      const db = await unsettled();
      refuse();
      const context = await contextOf(db, 'statistics-update');

      await expect(endStatisticsUpdate(context, FINDING)).rejects.toThrow(
        'The end of the statistics update was refused: not_calendar_derived.',
      );

      const [run] = await db.select({ day: taskRuns.competitionDayOn }).from(taskRuns);
      expect({
        last: await consolidatedAt(db, ENDING_GAME),
        run,
        jobs: await pendingJobs(db),
        requests: await db.$count(calendarDerivationRequests),
      }).toStrictEqual({
        last: null,
        run: { day: null },
        jobs: [],
        requests: 0,
      });
    },
  );
});

/** Every item of the to-do list of Lot 1. */
async function todoItems(db: Database) {
  const { sections } = await todoList(db, 1);
  return sections.flatMap(({ items }) => items);
}

describe('the to-do list after the update', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[CA-IHM-24] [JOU-10] gives the candidates of a player added while the source failed once an update reaches it', async () => {
    const here = await world();
    const { db } = here;
    const { id } = await insertUnmappedPlayer(db, { displayName: 'Dario Castell' });
    const fake = createFakeStatsSource();
    holder.source = fake;
    fake.inject({ kind: 'outage', times: OUTAGE_CALLS });
    await updateAt(here, nov(8, 14));
    const mapping = { ref: { kind: 'player_edit', id }, displayName: 'Dario Castell' };
    await expect(todoItems(db)).resolves.toContainEqual({ ...mapping, candidates: [] });

    fake.clearFaults();
    await expect(updateAt(here, nov(9, 14))).resolves.toStrictEqual(SUCCEEDED);

    await expect(todoItems(db)).resolves.toContainEqual({
      ...mapping,
      candidates: ['p02', 'p03'].map((ref): unknown =>
        expect.objectContaining({ sourcePlayerRef: ref }),
      ),
    });
  });

  it('[CA-JOU-14] [JOU-22] suggests the pause of an active player when an update brings his tenth team game missed in a row, not the ninth, and leaves him active', async () => {
    const here = await world();
    const { db } = here;
    const { id } = await insertPlayer(db, { source: 'p01' });
    const rounds = ['r01:h1', 'r02:h2', 'r03:h1', 'r04:h4', 'r05:h1', 'r06:h6', 'r07:h1'];
    const missed = [
      ...['s3g1', 's3g2', 's3g3'].map((game) => `${PREVIOUS_SEASON}:${game}`),
      ...rounds.map((game) => `${SEASON}:${game}`),
    ];
    const fake = createFakeStatsSource();
    const refs = async () => {
      const items = await todoItems(db);
      return items.map(({ ref }) => ref);
    };

    holder.source = answering(fake, { isLastRoundPlayed: false, missed });
    await updateAt(here, nov(7, 14));
    await expect(refs()).resolves.toStrictEqual([{ kind: 'new_player' }]);

    holder.source = answering(fake, { isLastRoundPlayed: true, missed });
    await updateAt(here, nov(8, 14));

    await expect(refs()).resolves.toStrictEqual([{ kind: 'new_player' }, { kind: 'player', id }]);
    await expect(
      db.select({ status: followedPlayers.status }).from(followedPlayers),
    ).resolves.toStrictEqual([{ status: 'active' }]);
  });
});
