import { and, asc, eq, gt } from 'drizzle-orm';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  boxScores,
  calendarDerivationRequests,
  cases,
  createTestDatabase,
  events,
  games,
  recalculationJobs,
  taskRuns,
} from '@/lib/db';
import { enqueue, requestRefetch } from '@/lib/games';
import { requestFullRecalculation } from '@/lib/sensitivity';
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
  MEDIA_STORM,
  setOwnerParam,
} from '@/lib/testing';
import { fixedClock, installFakeClock, now, toEpochMs } from '@/lib/time';

import { fetchQueueHooks } from './fetch-hooks';
import { runRecalculation } from './recalculation';
import { runStatisticsFetch } from './statistics-fetch';

import type { Database } from '@/lib/db';
import type { CasesChanges, FetchNeed } from '@/lib/games';
import type { TaskContext } from '@/lib/scheduler';
import type { PlayerId } from '@/lib/stats-engine';
import type {
  SourceBoxScore,
  StatsSource,
  StatsSourceAccess,
  StatsSourceOutcome,
} from '@/lib/stats-source';
import type { LeaguePlayer } from '@/lib/testing';
import type { EpochMs } from '@/lib/time';

// The source that the handler and the refetch ask for: the test's own, once it sets one.
const holder = vi.hoisted(() => ({ source: null as StatsSource | null }));
vi.mock(import('@/lib/stats-source'), async (importOriginal) => {
  const original = await importOriginal();
  const access = (): StatsSourceAccess =>
    holder.source === null ? original.statsSource() : { ok: true, source: holder.source };
  return { ...original, statsSource: vi.fn(access) };
});

const DAY_MS = 86_400_000;
const PASS = '6c1d7a2e-3b48-4f95-8e07-1a9c5d2b7f30';
const SEASON = '2025-26';
// The final game of the invented league that the source lists without box scores, on
// Thursday 30 October 2025 (US date), between the fourth team at home and the first.
const WITHOUT_BOX_SCORES = '2025-26:r04:h4';
const HOME_TEAM = '4';
const AWAY_TEAM = '1';
// That US date at noon UTC.
const GAME_DAY = Date.UTC(2025, 9, 30, 12);
// The default of `games.boxScoreUnavailableAfterDays`: past these counted days, a missing box
// score is unavailable.
const UNAVAILABLE_AFTER_DAYS = 30;
// 29 November 2025 at noon UTC, in Paris the 30th counted day after that US date; a day later, the 31st.
const LAST_AWAITED_DAY = toEpochMs(GAME_DAY + UNAVAILABLE_AFTER_DAYS * DAY_MS);
// 1 July 2026 at noon UTC, after the season 2025-26, which is not stored yet.
const AFTER_SEASON = toEpochMs(Date.UTC(2026, 6, 1, 12));
// The most games a baseline of the invented league holds, a team playing ten games a season.
const LEAGUE_BASELINE_GAMES = 9;
// The day of the event saved to verify, in the season whose schedule is not stored.
const EVENT_DAY = '2025-11-04';
// More reads than any test asks for: a run that reads again and again fails instead of spinning.
const MAX_CALLS = 30;

type BoxScoresRead = Awaited<ReturnType<StatsSource['getSeasonBoxScores']>>;

/** The box scores as the source gives them once it has published the line of the third player in the game without box scores. */
function withMissingLine(read: BoxScoresRead): BoxScoresRead {
  if (!read.ok || read.value.kind !== 'read') {
    return read;
  }
  const { data, sidesWithLines } = read.value;
  const model = data.find((line) => line.player === 'p03' && !line.didNotPlay);
  if (model === undefined) {
    return read;
  }
  const line: SourceBoxScore = {
    ...model,
    game: WITHOUT_BOX_SCORES,
    team: HOME_TEAM,
    opponent: AWAY_TEAM,
    isHome: true,
  };
  const sides = { game: WITHOUT_BOX_SCORES, home: true, away: true };
  const value = {
    ...read.value,
    data: [...data, line],
    sidesWithLines: [...sidesWithLines, sides],
  };
  const outcome: StatsSourceOutcome<typeof value> = { ...read, value };
  return outcome;
}

/** A fresh fake behind the port, every read counted, with the line of `supplied` added once asked for. */
function sourceOf(supplied: { line: boolean }): StatsSource {
  const fake = createFakeStatsSource();
  let calls = 0;
  const counted = (): void => {
    calls += 1;
    if (calls > MAX_CALLS) {
      throw new Error(`The run asked the source more than ${String(MAX_CALLS)} times.`);
    }
  };
  return {
    ...fake,
    getSeasonGames: async (ctx, request) => {
      counted();
      return fake.getSeasonGames(ctx, request);
    },
    getSeasonPlayers: async (ctx, request) => {
      counted();
      return fake.getSeasonPlayers(ctx, request);
    },
    getSeasonBoxScores: async (ctx, request) => {
      counted();
      const read = await fake.getSeasonBoxScores(ctx, request);
      return supplied.line ? withMissingLine(read) : read;
    },
  };
}

/** A finished run of `taskKey` at the clock's instant, whose budget would end a day later. */
async function contextOf(
  db: Database,
  taskKey: 'statistics-fetch' | 'recalculation',
): Promise<TaskContext> {
  const at = now();
  const [run] = await db
    .insert(taskRuns)
    .values({
      taskKey,
      trigger: 'scheduled',
      dueAt: new Date(at),
      startedAt: new Date(at),
      finishedAt: new Date(at),
      result: 'succeeded',
      passId: PASS,
    })
    .returning({ id: taskRuns.id });
  return {
    db,
    now: at,
    budget: { endsAt: toEpochMs(at + DAY_MS) },
    passId: PASS,
    cursor: null,
    trigger: 'scheduled',
    runId: run?.id ?? 0,
  };
}

const fetchRun = async (db: Database) =>
  runStatisticsFetch(await contextOf(db, 'statistics-fetch'));
const recalculate = async (db: Database) => runRecalculation(await contextOf(db, 'recalculation'));

/** A database of the test's own at `at`, the media storm validated and `source` followed. */
async function base(at: EpochMs, source: LeaguePlayer) {
  const clock = fixedClock(at);
  onTestFinished(installFakeClock(clock));
  const created = await createTestDatabase();
  onTestFinished(created.close);
  const { db } = created;
  await insertEventType(db);
  const player = await insertPlayer(db, { source });
  return { db, clock, playerId: player.id };
}

/**
 * A media storm of `playerId` that an import brought, dated and sourced on `day`, with the
 * import covering the season 2025-26, then his cases recalculated as the owner asks.
 */
async function stormOn(
  db: Database,
  {
    playerId,
    day,
    precedence = 'established',
  }: { playerId: string; day: string; precedence?: 'established' | 'to_verify' },
): Promise<void> {
  const period = [{ eventTypeId: MEDIA_STORM, startOn: '2025-10-21', endOn: '2026-06-30' }];
  const request = await insertRequest(db, { playerId, types: period });
  const imported = await insertImport(db, { request, covered: period });
  const event = await insertHistoricalEvent(db, {
    playerId,
    originImportId: imported.id,
    overrides: {
      referenceDateOn: day,
      createdAt: new Date(now()),
      precedence,
    },
  });
  await insertEventSource(db, { playerEventId: event.id, overrides: { publicationDateOn: day } });
  await db.transaction(async (tx) => requestFullRecalculation(tx, 'recalculation'));
  await recalculate(db);
}

const gameIdOf = async (db: Database, ref: string): Promise<number> => {
  const [game] = await db.select({ id: games.id }).from(games).where(eq(games.sourceGameRef, ref));
  return game?.id ?? 0;
};

const caseOf = async (db: Database) =>
  db
    .select({
      status: cases.status,
      statusReason: cases.statusReason,
      measuredGameId: cases.measuredGameId,
    })
    .from(cases);

const jobsOf = async (db: Database) =>
  db
    .select({
      scope: recalculationJobs.scope,
      cause: recalculationJobs.cause,
      playerIds: recalculationJobs.playerIds,
      gameIds: recalculationJobs.gameIds,
      eventTypeIds: recalculationJobs.eventTypeIds,
    })
    .from(recalculationJobs)
    .orderBy(asc(recalculationJobs.id));

const requestsOf = async (db: Database) =>
  db
    .select({
      kind: calendarDerivationRequests.kind,
      playerId: calendarDerivationRequests.playerId,
      eventTypeId: calendarDerivationRequests.eventTypeId,
      cause: calendarDerivationRequests.cause,
      followsOwnerChange: calendarDerivationRequests.followsOwnerChange,
    })
    .from(calendarDerivationRequests)
    .orderBy(asc(calendarDerivationRequests.id));

const unavailableOf = async (db: Database) =>
  db
    .select({ playerId: boxScores.playerId, gameId: boxScores.gameId })
    .from(boxScores)
    .where(eq(boxScores.status, 'unavailable'));

/** A file of the season 2025-26 at the level `priority`, as an import or a career asks for it. */
const seasonFile = (
  kind: 'season_games' | 'season_box_scores',
  priority: FetchNeed['priority'],
): FetchNeed => ({ kind, season: SEASON, isManualRefetch: false, priority });

/** What the chain has written: the pending jobs and requests, and the unavailable box scores. */
const stateOf = async (db: Database) => ({
  jobs: await jobsOf(db),
  requests: await requestsOf(db),
  unavailable: await unavailableOf(db),
});

const SUCCEEDED = { kind: 'done', result: 'succeeded' } as const;
// A job of a unit's changes, which names no type.
const JOB = { scope: 'statistics_update', eventTypeIds: null } as const;

const statisticsUpdate = (playerIds: readonly PlayerId[], gameIds: readonly number[]) => ({
  kind: 'statistics_update' as const,
  playerIds,
  gameIds,
});

describe('the hooks of the fetch queue', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[CL-SEN-16] [CL-SEN-17] records one recalculation job per change, in the order of the list, each with its own cause, and wakes nothing else', async () => {
    const { db, playerId } = await base(AFTER_SEASON, 'p05');
    const other = await insertPlayer(db, { source: 'p09' });
    const changes: CasesChanges = [
      { cause: 'stats_correction', scope: statisticsUpdate([playerId], [7]) },
      { cause: 'new_cases', scope: statisticsUpdate([other.id], [3, 8]) },
      { cause: 'baseline_updated', scope: statisticsUpdate([playerId, other.id], [2]) },
    ];

    await expect(
      db.transaction(async (tx) => fetchQueueHooks.onCasesChanged(tx, changes)),
    ).resolves.toStrictEqual({ ok: true, value: undefined });

    await expect(jobsOf(db)).resolves.toStrictEqual([
      { ...JOB, cause: 'stats_correction', playerIds: [playerId], gameIds: [7] },
      { ...JOB, cause: 'new_cases', playerIds: [other.id], gameIds: [3, 8] },
      { ...JOB, cause: 'baseline_updated', playerIds: [playerId, other.id], gameIds: [2] },
    ]);
    await expect(requestsOf(db)).resolves.toStrictEqual([]);
  });

  it.each([
    { hook: 'onTeamHistoryChanged', cause: 'team_history_changed' },
    { hook: 'onHistoryStored', cause: 'history_stored' },
  ] as const)(
    '[CL-TAX-19] [CL-STA-25] $hook records one full derivation request of the player, cause $cause, and no recalculation job of its own',
    async ({ hook, cause }) => {
      const { db, playerId } = await base(AFTER_SEASON, 'p05');

      await expect(
        db.transaction(async (tx) => fetchQueueHooks[hook](tx, playerId)),
      ).resolves.toStrictEqual({ ok: true, value: undefined });

      await expect(requestsOf(db)).resolves.toStrictEqual([
        { kind: 'full', playerId, eventTypeId: null, cause, followsOwnerChange: false },
      ]);
      await expect(jobsOf(db)).resolves.toStrictEqual([]);
    },
  );

  it('[CA-STA-14] [STA-35] [STA-44] [CL-STA-11] makes the case of a game listed without box scores not measurable after 30 counted days, and measurable again once a refetch brings his line', async () => {
    const supplied = { line: false };
    holder.source = sourceOf(supplied);
    onTestFinished(() => {
      holder.source = null;
    });
    const { db, clock, playerId } = await base(LAST_AWAITED_DAY, 'p03');
    await insertLeagueSeason(db, SEASON);
    await insertBoxScores(db, { playerId, source: 'p03', season: SEASON });
    await stormOn(db, { playerId, day: '2025-10-29' });
    const gameId = await gameIdOf(db, WITHOUT_BOX_SCORES);
    const pending = {
      status: 'awaiting_game',
      statusReason: 'statistics_pending',
      measuredGameId: gameId,
    };
    await expect(caseOf(db)).resolves.toStrictEqual([pending]);

    // The 30th counted day: a stored answer leaves the missing box score awaited.
    await enqueue(db, seasonFile('season_games', 3));
    const onLastDay = { outcome: await fetchRun(db), unavailable: await unavailableOf(db) };
    await recalculate(db);
    expect({ ...onLastDay, cases: await caseOf(db) }).toStrictEqual({
      outcome: SUCCEEDED,
      unavailable: [],
      cases: [pending],
    });

    // The 31st: the next stored answer marks it unavailable, and the recalculation follows.
    clock.advance(DAY_MS);
    await enqueue(db, seasonFile('season_box_scores', 3));
    const pastDelay = { outcome: await fetchRun(db), ...(await stateOf(db)) };
    await recalculate(db);
    expect({ ...pastDelay, cases: await caseOf(db) }).toStrictEqual({
      outcome: SUCCEEDED,
      cases: [
        { status: 'not_measurable', statusReason: 'box_score_unavailable', measuredGameId: gameId },
      ],
      jobs: [{ ...JOB, cause: 'new_cases', playerIds: [playerId], gameIds: [gameId] }],
      requests: [],
      unavailable: [{ playerId, gameId }],
    });

    // The owner asks for the game again, and the source now gives his line.
    supplied.line = true;
    const refetch = await requestRefetch(db, { kind: 'game', gameId, priority: 1 });
    const refetched = { refetch: refetch.ok, outcome: await fetchRun(db), ...(await stateOf(db)) };
    await recalculate(db);
    expect({ ...refetched, cases: await caseOf(db) }).toStrictEqual({
      refetch: true,
      outcome: SUCCEEDED,
      cases: [{ status: 'measured', statusReason: null, measuredGameId: gameId }],
      // His line replaces the placeholder: a correction, then a new case, in that order.
      jobs: [
        { ...JOB, cause: 'stats_correction', playerIds: [playerId], gameIds: [gameId] },
        { ...JOB, cause: 'new_cases', playerIds: [playerId], gameIds: [gameId] },
      ],
      requests: [
        {
          kind: 'full',
          playerId,
          eventTypeId: null,
          cause: 'team_history_changed',
          followsOwnerChange: false,
        },
      ],
      unavailable: [],
    });
  });

  it("[CA-IMP-10] [IMP-18] [CL-IMP-17] classifies the case of an event saved to verify and the event's precedence, its player's schedule not stored, in the recalculation that the arrival of that schedule records, before the case is measured", async () => {
    holder.source = sourceOf({ line: false });
    onTestFinished(() => {
      holder.source = null;
    });
    const { db, playerId } = await base(AFTER_SEASON, 'p05');
    await setOwnerParam(db, 'games.minBaselineGames', LEAGUE_BASELINE_GAMES);
    await stormOn(db, { playerId, day: EVENT_DAY, precedence: 'to_verify' });
    const precedenceOf = async () =>
      db
        .select({ precedence: events.precedence })
        .from(events)
        .where(eq(events.playerId, playerId));
    await expect(caseOf(db)).resolves.toStrictEqual([
      { status: 'awaiting_game', statusReason: 'precedence_to_verify', measuredGameId: null },
    ]);
    await expect(precedenceOf()).resolves.toStrictEqual([{ precedence: 'to_verify' }]);

    await enqueue(db, seasonFile('season_games', 4));
    await enqueue(db, seasonFile('season_box_scores', 4));
    const outcome = await fetchRun(db);
    const stored = await db
      .select({ id: games.id })
      .from(games)
      .where(eq(games.season, SEASON))
      .orderBy(asc(games.id));
    const played = await db
      .select({ id: boxScores.gameId })
      .from(boxScores)
      .where(eq(boxScores.playerId, playerId))
      .orderBy(asc(boxScores.gameId));
    expect({ outcome, jobs: await jobsOf(db), requests: await requestsOf(db) }).toStrictEqual({
      outcome: SUCCEEDED,
      // The schedule, then his lines, each a change of its own unit.
      jobs: [
        {
          ...JOB,
          cause: 'baseline_updated',
          playerIds: [playerId],
          gameIds: stored.map(({ id }) => id),
        },
        { ...JOB, cause: 'new_cases', playerIds: [playerId], gameIds: played.map(({ id }) => id) },
      ],
      requests: [
        {
          kind: 'full',
          playerId,
          eventTypeId: null,
          cause: 'history_stored',
          followsOwnerChange: false,
        },
      ],
    });

    await recalculate(db);
    const [measured] = await db
      .select({ id: games.id })
      .from(boxScores)
      .innerJoin(games, eq(games.id, boxScores.gameId))
      .where(
        and(
          eq(boxScores.playerId, playerId),
          gt(games.gameDayOn, EVENT_DAY),
          gt(boxScores.minutes, 0),
        ),
      )
      .orderBy(asc(games.scheduledStartAt))
      .limit(1);
    await expect(caseOf(db)).resolves.toStrictEqual([
      { status: 'measured', statusReason: null, measuredGameId: measured?.id },
    ]);
    // Its source, dated on the event's day, precedes the US date of the measured game.
    await expect(precedenceOf()).resolves.toStrictEqual([{ precedence: 'established' }]);
  });
});
