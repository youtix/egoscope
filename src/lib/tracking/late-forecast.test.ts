import { asc, eq, inArray, ne } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import {
  backtestCoveragePeriods,
  caseHistoryEntries,
  cases,
  createTestDatabase,
  games,
  profileValueVersions,
  trackedCases,
} from '@/lib/db';
import {
  BIRTHDAY,
  DATABASE_TEST_TIMEOUT_MS,
  insertAwaitingCaseWithEvent,
  insertBoxScores,
  insertCalendarCase,
  insertCalendarType,
  insertEventType,
  insertForecastVersion,
  insertLeagueSeason,
  insertPlayer,
  insertProfile,
  insertTrackedCase,
  insertTrend,
  leaguePlayerId,
  MEDIA_STORM,
  teamOneGameOn,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { refreshForecasts } from './forecasts';
import { trackedCase } from './queries';
import { required } from './stored-values';

import type { Database } from '@/lib/db';
import type { FixedClock } from '@/lib/time';

const P01 = leaguePlayerId('p01');
const P02 = leaguePlayerId('p02');
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
// T, the start of his game of 10 November, at 19:30 in New York; N, five days later, the first
// run after it; and the instant his case was created, two days before T.
const T = toEpochMs(Date.UTC(2026, 10, 11, 0, 30));
const N = toEpochMs(T + 5 * DAY_MS);
const CREATED = toEpochMs(T - 2 * DAY_MS);
// The case threshold of the pair's calculations (SEN-31).
const THRESHOLD = 6;
const INCONCLUSIVE = {
  validCount: 4,
  meanGap: 0.1,
  verdictLevel: 'inconclusive',
  verdictDirection: null,
  profileConfidence: 'low',
} as const;
const POSSIBLE = {
  validCount: 6,
  meanGap: 0.85,
  verdictLevel: 'possible',
  verdictDirection: 'increase',
  profileConfidence: 'medium',
} as const;
// What file 08 writes once a game is measured: a valid case (SEN-07).
const MEASURED = {
  status: 'measured',
  statusReason: null,
  performanceIndex: 14.2,
  baselineSeason: '2026-27',
  baselinePhase: 'regular_season',
  baselineGameCount: 12,
  baselineMean: 12.5,
  baselineStandardDeviation: 3.4,
  baselineStatus: 'provisional',
  baselineIsPartial: true,
  normalizedGap: 0.5,
  gapStatus: 'provisional',
} as const satisfies Partial<typeof cases.$inferInsert>;
const AWAITING = { status: 'awaiting_game', statusReason: 'statistics_pending' } as const;
const MEASURED_ENTRY = { status: 'measured', statusReason: null } as const;
/** The stored forecast of a case late at `at` from the pair's possible profile. */
const lateAt = (at: number) => ({
  forecastState: 'late',
  forecastSource: 'player_profile',
  forecastLevel: 'possible',
  forecastDirection: 'increase',
  announcedMeanGap: 0.85,
  forecastCaseCount: 6,
  forecastProfileConfidence: 'medium',
  forecastFrozenAt: at,
  awaitingLateForecast: false,
});
/** The stored forecast of a case frozen at T without forecast, awaiting a late one or not. */
const noneAtT = (isAwaiting: boolean) => ({
  forecastState: 'none',
  forecastSource: 'none',
  forecastLevel: null,
  forecastDirection: null,
  announcedMeanGap: null,
  forecastCaseCount: null,
  forecastProfileConfidence: null,
  forecastFrozenAt: T,
  awaitingLateForecast: isAwaiting,
});

describe('the late forecast of a tracked case', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  type State = Pick<typeof caseHistoryEntries.$inferInsert, 'status' | 'statusReason'>;
  let db: Database;
  let clock: FixedClock;
  let gameId: number;
  // The historical-only profile of the pair and trend of the type, by type.
  let profileIds: Readonly<Record<string, number>>;
  let trendIds: Readonly<Record<string, number>>;

  /** A version of the pair's profile, or of the type's trend, effective at `at`. */
  const addValues = async (
    subject: 'pair' | 'trend',
    values: Pick<
      typeof profileValueVersions.$inferInsert,
      'validCount' | 'meanGap' | 'verdictLevel' | 'verdictDirection' | 'profileConfidence'
    >,
    { at, eventTypeId = MEDIA_STORM }: Readonly<{ at: number; eventTypeId?: string }>,
  ) =>
    db.insert(profileValueVersions).values({
      ...(subject === 'pair'
        ? { sensitivityProfileId: required(profileIds[eventTypeId]), validCaseThreshold: THRESHOLD }
        : { generalTrendId: required(trendIds[eventTypeId]) }),
      ...values,
      effectiveAt: new Date(at),
    });
  /** His tracked case, of `caseId`, with version 1 without forecast at its creation unless `hasVersion` is false; measured at T. */
  const trackCase = async (caseId: number, createdAt: number, hasVersion = true) => {
    const tracked = await insertTrackedCase(db, { caseId });
    if (hasVersion) {
      await insertForecastVersion(db, {
        trackedCaseId: tracked.id,
        overrides: { effectiveAt: new Date(createdAt) },
      });
    }
    await db
      .update(cases)
      .set({ ...MEASURED, measuredGameId: gameId })
      .where(eq(cases.id, caseId));
    return tracked.id;
  };
  /** His media-storm case created at `createdAt` from an article an hour earlier, measured at T. */
  const trackedCaseAt = async (createdAt: number, hasVersion = true) => {
    const publishedAt = toEpochMs(createdAt - HOUR_MS);
    const written = await insertAwaitingCaseWithEvent(db, {
      playerId: P01,
      createdAt: toEpochMs(createdAt),
      publishedAt,
    });
    return trackCase(written.case.id, createdAt, hasVersion);
  };
  /** A covering period of his media storm recorded at `at`, as an import brings it. */
  const addCoverage = async (at: number) =>
    db.insert(backtestCoveragePeriods).values({
      playerId: P01,
      eventTypeId: MEDIA_STORM,
      startOn: '2025-11-01',
      endOn: '2026-10-31',
      sheetVersionNumber: 1,
      origin: 'merge',
      recordedAt: new Date(at),
    });
  /** `count` historical cases of the pair, of his media storm by default, created at `at` and measured now. */
  const addCases = async (at: number, count = THRESHOLD, eventTypeId = MEDIA_STORM) => {
    // One case of a pair per game: each takes one of the season's other games.
    const others = await db
      .select({ id: games.id })
      .from(games)
      .where(ne(games.id, gameId))
      .orderBy(asc(games.scheduledStartAt))
      .limit(count);
    const rows = await db
      .insert(cases)
      .values(
        others.map(({ id }) => ({
          playerId: P01,
          eventTypeId,
          origin: 'historical' as const,
          createdAt: new Date(at),
          referenceInstantOrigin: 'known_in_advance' as const,
          ...MEASURED,
          measuredGameId: id,
        })),
      )
      .returning({ id: cases.id });
    return rows.map(({ id }) => id);
  };
  /** A history entry of each case, recorded at `at`. */
  const addEntries = async (caseIds: readonly number[], at: number, state: State) =>
    db.insert(caseHistoryEntries).values(
      caseIds.map((caseId) => ({
        caseId,
        recordedAt: new Date(at),
        ...state,
        cause: 'new_cases' as const,
      })),
    );
  /** The current state of the cases. */
  const setCurrent = async (
    caseIds: readonly number[],
    state: Partial<typeof cases.$inferInsert>,
  ) =>
    db
      .update(cases)
      .set(state)
      .where(inArray(cases.id, [...caseIds]));
  /** An import recorded at `at`: its coverage and six cases created then, awaiting their statistics then. */
  const importAt = async (at: number) => {
    await addCoverage(at);
    const ids = await addCases(at);
    await addEntries(ids, at, AWAITING);
    return ids;
  };
  /** The refresh run at `at`, in a transaction of its own. */
  const runAt = async (at: number) => {
    clock.advance(at - clock.now());
    return db.transaction(async (tx) => refreshForecasts(tx));
  };
  /** The stored forecast of a tracked case. */
  const freezeOf = async (trackedCaseId: number) => {
    const [row] = await db.select().from(trackedCases).where(eq(trackedCases.id, trackedCaseId));
    const { forecastState, forecastSource, forecastLevel, forecastDirection } = required(row);
    const { announcedMeanGap, forecastCaseCount, forecastProfileConfidence } = required(row);
    const { forecastFrozenAt, awaitingLateForecast } = required(row);
    return {
      forecastState,
      forecastSource,
      forecastLevel,
      forecastDirection,
      announcedMeanGap,
      forecastCaseCount,
      forecastProfileConfidence,
      forecastFrozenAt: forecastFrozenAt?.getTime() ?? null,
      awaitingLateForecast,
    };
  };

  /** His birthday case at his game of 10 November, created two days before T and measured at T. */
  const birthdayCase = async () => {
    const written = await insertCalendarCase(db, {
      playerId: P01,
      derivedGameId: gameId,
      createdAt: CREATED,
    });
    return trackCase(written.case.id, CREATED);
  };

  beforeEach(async () => {
    clock = fixedClock(toEpochMs(T - 40 * DAY_MS));
    onTestFinished(installFakeClock(clock));
    const database = await createTestDatabase();
    onTestFinished(database.close);
    ({ db } = database);
    await insertEventType(db);
    await insertLeagueSeason(db, '2026-27');
    await insertPlayer(db);
    await insertBoxScores(db, { playerId: P01, source: 'p01', season: '2026-27' });
    ({ gameId } = await teamOneGameOn(db, '2026-11-10'));
    await db
      .update(games)
      .set({ scheduledStartAt: new Date(T) })
      .where(eq(games.id, gameId));
    await insertCalendarType(db);
    const profiles: Record<string, number> = {};
    const trends: Record<string, number> = {};
    for (const eventTypeId of [MEDIA_STORM, BIRTHDAY]) {
      const scope = { eventTypeId, view: 'historical_only', caseIds: [] } as const;
      const profile = await insertProfile(db, { ...scope, playerId: P01 });
      const trend = await insertTrend(db, scope);
      profiles[eventTypeId] = profile.id;
      trends[eventTypeId] = trend.id;
      // The trend is inconclusive for thirty days before T.
      await db.insert(profileValueVersions).values({
        generalTrendId: trend.id,
        ...INCONCLUSIVE,
        effectiveAt: new Date(T - 30 * DAY_MS),
      });
    }
    profileIds = profiles;
    trendIds = trends;
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[SUI-10] [CA-SUI-03] gives the forecast of an import made after the game, once its cases are measured, late at the run, whatever an awaiting tracked case of the pair', async () => {
    const tracked = await trackedCaseAt(CREATED);
    const ids = await importAt(T + DAY_MS);
    await addEntries(ids, T + 2 * DAY_MS, MEASURED_ENTRY);
    await addValues('pair', POSSIBLE, { at: T + 2 * DAY_MS });
    await insertAwaitingCaseWithEvent(db, {
      playerId: P01,
      createdAt: toEpochMs(N - HOUR_MS),
      publishedAt: toEpochMs(N - 2 * HOUR_MS),
    });

    await expect(runAt(N)).resolves.toStrictEqual({
      versionsAdded: 1,
      versionsRemoved: 0,
      frozen: 0,
      frozenWithoutForecast: 1,
      late: 1,
      lateWithoutForecast: 0,
    });

    await expect(freezeOf(tracked)).resolves.toStrictEqual(lateAt(N));
    const [row] = await db.select().from(trackedCases).where(eq(trackedCases.id, tracked));
    await expect(trackedCase(db, required(row).caseId)).resolves.toMatchObject({
      forecast: {
        state: 'late',
        forecast: {
          source: 'player_profile',
          level: 'possible',
          direction: 'increase',
          announcedMeanGap: 0.85,
          caseCount: 6,
          profileConfidence: 'medium',
        },
        frozenAt: N,
      },
      forecastAtTipOff: null,
    });
  });

  it('[SUI-10] [CL-SUI-05] gives none to a case whose type an empty import covered before T, whatever came after', async () => {
    const tracked = await trackedCaseAt(CREATED);
    await addCoverage(T - DAY_MS);
    const ids = await importAt(T + DAY_MS);
    await addEntries(ids, T + 2 * DAY_MS, MEASURED_ENTRY);
    await addValues('pair', POSSIBLE, { at: T + 2 * DAY_MS });

    await runAt(N);

    await expect(freezeOf(tracked)).resolves.toStrictEqual(noneAtT(false));
  });

  it('[SUI-10] [CL-SUI-05] counts an import recorded at T itself as made after it', async () => {
    const tracked = await trackedCaseAt(CREATED);
    const ids = await importAt(T);
    await addEntries(ids, T + 2 * DAY_MS, MEASURED_ENTRY);
    await addValues('pair', POSSIBLE, { at: T + 2 * DAY_MS });

    await runAt(N);

    await expect(freezeOf(tracked)).resolves.toStrictEqual(lateAt(N));
  });

  it('[SUI-10] [CA-SUI-07] gives a late forecast to a case whose imported cases were not measured at T, once the last is', async () => {
    const tracked = await trackedCaseAt(CREATED);
    const ids = await importAt(T - DAY_MS);
    await addEntries(ids.slice(0, -1), T + DAY_MS, MEASURED_ENTRY);
    await addEntries(ids.slice(-1), T + 3 * DAY_MS, MEASURED_ENTRY);
    await addValues('pair', POSSIBLE, { at: T + 3 * DAY_MS });

    await runAt(N);

    await expect(freezeOf(tracked)).resolves.toStrictEqual(lateAt(N));
  });

  it('[SUI-10] [CL-SUI-05] waits while one historical case awaits its statistics, then gives the late forecast at the run that finds it measured', async () => {
    const tracked = await trackedCaseAt(CREATED);
    const ids = await importAt(T - DAY_MS);
    await addEntries(ids.slice(0, -1), T + DAY_MS, MEASURED_ENTRY);
    await setCurrent(ids.slice(-1), AWAITING);

    await runAt(N);
    await expect(freezeOf(tracked)).resolves.toStrictEqual(noneAtT(true));

    await setCurrent(ids.slice(-1), MEASURED_ENTRY);
    await addEntries(ids.slice(-1), N + DAY_MS, MEASURED_ENTRY);
    await addValues('pair', POSSIBLE, { at: N + DAY_MS });
    await expect(runAt(N + 2 * DAY_MS)).resolves.toMatchObject({ late: 1 });

    await expect(freezeOf(tracked)).resolves.toStrictEqual(lateAt(N + 2 * DAY_MS));
  });

  it.each([
    ['one historical case measured', 1, MEASURED_ENTRY],
    [
      'every historical case not measurable',
      THRESHOLD,
      { status: 'not_measurable', statusReason: 'no_game_within_window' },
    ],
  ] as const)(
    '[CL-SUI-05] gives none, awaiting nothing, to a case whose pair had its data at T: %s an hour before',
    async (_state, count, state) => {
      const tracked = await trackedCaseAt(CREATED);
      const ids = await importAt(T - DAY_MS);
      await addEntries(ids.slice(0, count), T - HOUR_MS, state);
      await addValues('pair', POSSIBLE, { at: T + DAY_MS });

      await runAt(N);

      await expect(freezeOf(tracked)).resolves.toStrictEqual(noneAtT(false));
    },
  );

  it('[SUI-10] [CL-SUI-05] counts a historical case with no history entry before T as not measured then', async () => {
    const tracked = await trackedCaseAt(CREATED);
    await addCoverage(T - HOUR_MS);
    const ids = await addCases(T - HOUR_MS);
    await addEntries(ids, T + HOUR_MS, MEASURED_ENTRY);
    await addValues('pair', POSSIBLE, { at: T + HOUR_MS });

    await runAt(N);

    await expect(freezeOf(tracked)).resolves.toStrictEqual(lateAt(N));
  });

  it('[CL-SUI-05] keeps waiting while a historical case of the pair awaits the owner', async () => {
    const tracked = await trackedCaseAt(CREATED);
    const ids = await importAt(T - DAY_MS);
    await addEntries(ids, T + DAY_MS, MEASURED_ENTRY);
    await setCurrent(ids.slice(-1), {
      status: 'awaiting_game',
      statusReason: 'mapping_not_established',
      measuredGameId: null,
    });
    await addValues('pair', POSSIBLE, { at: T + DAY_MS });

    await expect(runAt(N)).resolves.toMatchObject({ frozenWithoutForecast: 1, late: 0 });

    await expect(freezeOf(tracked)).resolves.toStrictEqual(noneAtT(true));
  });

  it('[SUI-10] [CL-SUI-05] keeps waiting while no import covers the type', async () => {
    const tracked = await trackedCaseAt(CREATED);

    await runAt(N);
    await expect(runAt(N + DAY_MS)).resolves.toMatchObject({ late: 0, lateWithoutForecast: 0 });

    await expect(freezeOf(tracked)).resolves.toStrictEqual(noneAtT(true));
  });

  it('[SUI-10] [SUI-08] ends the wait without forecast when the import leaves the pair and the type inconclusive', async () => {
    const tracked = await trackedCaseAt(CREATED);
    const ids = await importAt(T + DAY_MS);
    await addEntries(ids, T + 2 * DAY_MS, MEASURED_ENTRY);
    await addValues('pair', INCONCLUSIVE, { at: T + 2 * DAY_MS });

    await expect(runAt(N)).resolves.toMatchObject({ late: 0, lateWithoutForecast: 1 });

    await expect(freezeOf(tracked)).resolves.toStrictEqual(noneAtT(false));
  });

  it('[SUI-10] [SUI-08] takes the trend for a late forecast when the import leaves the pair below its threshold', async () => {
    const tracked = await trackedCaseAt(CREATED);
    await addValues('trend', POSSIBLE, { at: T + DAY_MS });
    await addCoverage(T + DAY_MS);
    const ids = await addCases(T + DAY_MS, 3);
    await addEntries(ids, T + DAY_MS, MEASURED_ENTRY);
    await addValues('pair', { ...POSSIBLE, validCount: 3 }, { at: T + 2 * DAY_MS });

    await runAt(N);

    await expect(freezeOf(tracked)).resolves.toStrictEqual({
      ...lateAt(N),
      forecastSource: 'general_trend',
    });
  });

  it('[SUI-10] [CA-SUI-04] never replaces a trend forecast frozen at T by a late one after an import', async () => {
    await addValues('trend', POSSIBLE, { at: T - 10 * DAY_MS });
    const tracked = await trackedCaseAt(CREATED, false);
    await insertForecastVersion(db, {
      trackedCaseId: tracked,
      overrides: {
        effectiveAt: new Date(CREATED),
        source: 'general_trend',
        level: 'possible',
        direction: 'increase',
        announcedMeanGap: 0.85,
        caseCount: 6,
        profileConfidence: 'medium',
      },
    });
    const ids = await importAt(T + DAY_MS);
    await addEntries(ids, T + 2 * DAY_MS, MEASURED_ENTRY);
    await addValues('pair', { ...POSSIBLE, meanGap: 1.2 }, { at: T + 2 * DAY_MS });

    await runAt(N);
    await expect(runAt(N + DAY_MS)).resolves.toMatchObject({ frozen: 0, late: 0 });

    await expect(freezeOf(tracked)).resolves.toStrictEqual({
      ...lateAt(T),
      forecastState: 'frozen',
      forecastSource: 'general_trend',
    });
  });

  it.each([
    ['at T', T],
    ['after T', T + HOUR_MS],
  ] as const)(
    '[CL-SUI-18] [SUI-10] gives none, awaiting nothing, to a case created %s, whatever the data',
    async (_when, createdAt) => {
      const tracked = await trackedCaseAt(createdAt);
      const ids = await importAt(T + DAY_MS);
      await addEntries(ids, T + 2 * DAY_MS, MEASURED_ENTRY);
      await addValues('pair', POSSIBLE, { at: T + 2 * DAY_MS });

      await runAt(N);

      await expect(freezeOf(tracked)).resolves.toStrictEqual(noneAtT(false));
    },
  );

  it('[SUI-08] [SUI-09] reads the profile of each player’s pair apart in one run', async () => {
    await insertPlayer(db, { source: 'p02' });
    await addValues('pair', POSSIBLE, { at: CREATED + HOUR_MS });
    const first = await trackedCaseAt(CREATED);
    const written = await insertAwaitingCaseWithEvent(db, {
      playerId: P02,
      createdAt: CREATED,
      publishedAt: toEpochMs(CREATED - HOUR_MS),
    });
    const second = await trackCase(written.case.id, CREATED);

    await runAt(N);

    await expect(freezeOf(first)).resolves.toStrictEqual({ ...lateAt(T), forecastState: 'frozen' });
    await expect(freezeOf(second)).resolves.toStrictEqual(noneAtT(true));
  });

  it('[SUI-08] [CL-SUI-05] reads the trend of each type, and whether it is researched, apart in one run', async () => {
    await addValues('trend', POSSIBLE, { at: T + DAY_MS, eventTypeId: BIRTHDAY });
    const researched = await trackedCaseAt(CREATED);
    const derived = await birthdayCase();

    await expect(runAt(N)).resolves.toStrictEqual({
      versionsAdded: 1,
      versionsRemoved: 0,
      frozen: 0,
      frozenWithoutForecast: 2,
      late: 0,
      lateWithoutForecast: 0,
    });

    await expect(freezeOf(researched)).resolves.toStrictEqual(noneAtT(true));
    await expect(freezeOf(derived)).resolves.toStrictEqual(noneAtT(false));
  });

  describe('of a calendar-derived type, which no import covers', () => {
    it('[CL-SUI-05] gives none, awaiting nothing, when a historical case was measured before T', async () => {
      const tracked = await birthdayCase();
      const ids = await addCases(T - 10 * DAY_MS, 1, BIRTHDAY);
      await addEntries(ids, T - 10 * DAY_MS, MEASURED_ENTRY);

      await runAt(N);

      await expect(freezeOf(tracked)).resolves.toStrictEqual(noneAtT(false));
    });

    it('[SUI-10] [CL-SUI-05] gives a late forecast once its historical cases are measured', async () => {
      const tracked = await birthdayCase();
      const ids = await addCases(T - DAY_MS, THRESHOLD, BIRTHDAY);
      await addEntries(ids, T - DAY_MS, AWAITING);
      await addEntries(ids, T + DAY_MS, MEASURED_ENTRY);
      await addValues('pair', POSSIBLE, { at: T + DAY_MS, eventTypeId: BIRTHDAY });

      await runAt(N);

      await expect(freezeOf(tracked)).resolves.toStrictEqual(lateAt(N));
    });
  });
});
