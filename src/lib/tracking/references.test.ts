import { and, asc, eq, gt, ne } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  boxScores,
  cases,
  createTestDatabase,
  events,
  forecastVersions,
  games,
  profileValueVersions,
  regroupingExits,
  trackedCaseDecisions,
  trackedCases,
} from '@/lib/db';
import { ok } from '@/lib/result';
import { processRecalculationJobs, requestRecalculation } from '@/lib/sensitivity';
import {
  BIRTHDAY,
  DATABASE_TEST_TIMEOUT_MS,
  insertAwaitingCase,
  insertBoxScores,
  insertCalendarCase,
  insertDetectedEvent,
  insertEventType,
  insertForecastVersion,
  insertHistoricalEvent,
  insertImport,
  insertLeagueSeason,
  insertPlayer,
  insertProfile,
  insertRequest,
  insertTrackedCase,
  insertTrackedDecision,
  insertTrend,
  leaguePlayerId,
  MEDIA_STORM,
  teamOneGameOn,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { refreshForecasts } from './forecasts';
import { runReads } from './late-forecast';
import { moveCaseReferences } from './references';
import { required } from './stored-values';

import type { Database } from '@/lib/db';
import type { Regrouping } from '@/lib/sensitivity';
import type { StatsSourceAccess } from '@/lib/stats-source';
import type { FixedClock } from '@/lib/time';

// The recalculation of the run test reads the shared fake statistics source.
vi.mock(import('@/lib/stats-source'), async (importOriginal) => {
  const original = await importOriginal();
  const access = (): StatsSourceAccess => ({ ok: true, source: original.fakeStatsSource() });
  return { ...original, statsSource: vi.fn(access) };
});
// The reads of the history, watched so that a test sees whether an exit reads it.
vi.mock(import('./late-forecast'), async (importOriginal) => {
  const original = await importOriginal();
  return { ...original, runReads: vi.fn(original.runReads) };
});

const P01 = leaguePlayerId('p01');
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
// His game of 10 November, at 19:30 in New York, his case, detected two days before, and the
// regrouping, two hours after the start.
const TIP_OFF = toEpochMs(Date.UTC(2026, 10, 11, 0, 30));
const CREATED = toEpochMs(TIP_OFF - 2 * DAY_MS);
const AFTER = toEpochMs(TIP_OFF + 2 * HOUR_MS);
// The case threshold of the pair's calculations (SEN-31).
const THRESHOLD = 6;
// The values of his historical-only profile, as a recalculation writes them.
const POSSIBLE = {
  validCount: 6,
  meanGap: 0.85,
  verdictLevel: 'possible',
  verdictDirection: 'increase',
  profileConfidence: 'medium',
} as const;
const PROBABLE_DECREASE = {
  validCount: 12,
  meanGap: -0.4,
  verdictLevel: 'probable',
  verdictDirection: 'decrease',
  profileConfidence: 'high',
} as const;
// What file 08 writes once his game is measured: a valid case, its gap 0.5 (SEN-07).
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
// His case once its statistics are pending after the game: a measured game, no gap.
const PENDING = { status: 'awaiting_game', statusReason: 'statistics_pending' } as const;
// His case before any game: no measured game.
const NO_GAME = {
  status: 'awaiting_game',
  statusReason: 'game_not_played_yet',
  measuredGameId: null,
} as const;
// His case at a game whose line is unavailable: a measured game that the refresh does not follow.
const UNAVAILABLE = { status: 'not_measurable', statusReason: 'box_score_unavailable' } as const;
// The stored forecasts of a tracked case: frozen, late and none.
const FROZEN_DECREASE = {
  forecastState: 'frozen',
  forecastSource: 'player_profile',
  forecastLevel: 'probable',
  forecastDirection: 'decrease',
  announcedMeanGap: -0.4,
  forecastCaseCount: 12,
  forecastProfileConfidence: 'high',
  forecastFrozenAt: new Date(TIP_OFF),
} as const;
const LATE_TREND = {
  forecastState: 'late',
  forecastSource: 'general_trend',
  forecastLevel: 'possible',
  forecastDirection: 'increase',
  announcedMeanGap: 0.85,
  forecastCaseCount: 6,
  forecastProfileConfidence: 'medium',
  forecastFrozenAt: new Date(AFTER),
} as const;
const FROZEN_NONE = {
  forecastState: 'none',
  forecastSource: 'none',
  forecastFrozenAt: new Date(TIP_OFF),
} as const;
// A decision that moved the measured game, recorded with the start of the game it replaced.
const GAME_CHANGE = {
  kind: 'reference_date_corrected',
  effect: 'measured_game_change',
  replacedGameStartAt: new Date(TIP_OFF),
} as const;

/** The exit expected of his media storm, tied to `playerEventId`. */
const exitOf = (playerEventId: number, overallSubrow: string | null, gap: number | null) => ({
  playerEventId,
  playerId: P01,
  eventTypeId: MEDIA_STORM,
  overallSubrow,
  gapInForecastDirection: gap,
});

describe('the regrouping reaction of tracking', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  type CaseColumns = Partial<typeof cases.$inferInsert>;
  type TrackedColumns = Partial<typeof trackedCases.$inferInsert>;
  let db: Database;
  let clock: FixedClock;
  let gameId: number;
  let profileId: number;

  /**
   * His media storm case created two days before his game of 10 November, `MEASURED` there
   * unless `state` says otherwise, and its tracked case with `tracked`'s columns and version 1,
   * without forecast, at its creation.
   */
  const emptiedCase = async (state: CaseColumns = MEASURED, tracked: TrackedColumns = {}) => {
    const overrides = { createdAt: new Date(CREATED), measuredGameId: gameId, ...state };
    const { id: caseId } = await insertAwaitingCase(db, { playerId: P01, overrides });
    const { id } = await insertTrackedCase(db, { caseId, overrides: tracked });
    const effectiveAt = new Date(CREATED);
    await insertForecastVersion(db, { trackedCaseId: id, overrides: { effectiveAt } });
    return { caseId, trackedCaseId: id };
  };
  /** A media storm case of his awaiting its game, tracked unless `isTracked` is false. */
  const survivingCase = async (isTracked = true) => {
    const overrides: CaseColumns = isTracked ? {} : { origin: 'historical' };
    const { id: caseId } = await insertAwaitingCase(db, { playerId: P01, overrides });
    const tracked = isTracked ? await insertTrackedCase(db, { caseId }) : null;
    return { caseId, trackedCaseId: tracked?.id ?? null };
  };
  /** A detected storm of his, recorded at `createdAt`, in the case `caseId`, where the write put it. */
  const detectedIn = async (caseId: number, createdAt: number = CREATED) => {
    const at = new Date(createdAt);
    const overrides = { caseId, createdAt: at, referenceAt: at };
    const event = await insertDetectedEvent(db, { playerId: P01, overrides });
    return event.id;
  };
  /** An imported storm of his in the case `caseId`. */
  const importedIn = async (caseId: number) => {
    const request = await insertRequest(db, { playerId: P01 });
    const { id: originImportId } = await insertImport(db, { request });
    const event = await insertHistoricalEvent(db, {
      playerId: P01,
      originImportId,
      overrides: { caseId, createdAt: new Date(CREATED) },
    });
    return event.id;
  };
  /** A version of his historical-only profile, effective at `at` and written by a job then. */
  const addValues = async (values: typeof POSSIBLE | typeof PROBABLE_DECREASE, at: number) =>
    db.insert(profileValueVersions).values({
      sensitivityProfileId: profileId,
      validCaseThreshold: THRESHOLD,
      ...values,
      effectiveAt: new Date(at),
      recordedAt: new Date(at),
    });
  /** The reaction run at `at`, in a transaction of its own. */
  const regroupAt = async (at: number, regrouping: Regrouping) => {
    clock.advance(at - clock.now());
    return db.transaction(async (tx) => moveCaseReferences(tx, regrouping));
  };
  /** The reaction to the regrouping of `emptiedCaseId` into `survivingCaseId`, run after the start. */
  const regroup = async (
    emptiedCaseId: number,
    emptiedEventIds: readonly number[],
    survivingCaseId: number,
  ) => regroupAt(AFTER, { emptiedCaseId, emptiedEventIds, survivingCaseId });
  const exits = async () =>
    db
      .select({
        playerEventId: regroupingExits.playerEventId,
        playerId: regroupingExits.playerId,
        eventTypeId: regroupingExits.eventTypeId,
        overallSubrow: regroupingExits.overallSubrow,
        gapInForecastDirection: regroupingExits.gapInForecastDirection,
      })
      .from(regroupingExits)
      .orderBy(asc(regroupingExits.id));
  const decisions = async () =>
    db
      .select({
        id: trackedCaseDecisions.id,
        trackedCaseId: trackedCaseDecisions.trackedCaseId,
        playerEventId: trackedCaseDecisions.playerEventId,
        replacedGameStartAt: trackedCaseDecisions.replacedGameStartAt,
      })
      .from(trackedCaseDecisions)
      .orderBy(asc(trackedCaseDecisions.id));
  /** A decision on the tracked case, as `decisions` reads it. */
  const decided = async (trackedCaseId: number, overrides = {}) => {
    const { id, playerEventId, replacedGameStartAt } = await insertTrackedDecision(db, {
      trackedCaseId,
      overrides,
    });
    return { id, trackedCaseId, playerEventId, replacedGameStartAt };
  };

  beforeEach(async () => {
    clock = fixedClock(toEpochMs(CREATED - DAY_MS));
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
      .set({ scheduledStartAt: new Date(TIP_OFF) })
      .where(eq(games.id, gameId));
    ({ id: profileId } = await insertProfile(db, {
      playerId: P01,
      view: 'historical_only',
      caseIds: [],
    }));
    await insertTrend(db, { view: 'historical_only', caseIds: [] });
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[SUI-17] [CL-SUI-16] [CL-SUI-19] records the exit of a tracked case emptied after its start and moves its decisions to the surviving case, each keeping its id and the start it recorded', async () => {
    const emptied = await emptiedCase(MEASURED, FROZEN_DECREASE);
    const surviving = await survivingCase();
    const into = required(surviving.trackedCaseId);
    const own = await decided(into);
    const moved = await detectedIn(surviving.caseId);
    const change = await decided(emptied.trackedCaseId, { ...GAME_CHANGE, playerEventId: moved });
    const exclusion = await decided(emptied.trackedCaseId);
    const regrouping = {
      emptiedCaseId: emptied.caseId,
      emptiedEventIds: [moved],
      survivingCaseId: surviving.caseId,
    };

    await expect(regroupAt(AFTER, regrouping)).resolves.toStrictEqual(ok(undefined));

    await expect(exits()).resolves.toStrictEqual([exitOf(moved, 'probable_profile', -0.5)]);
    await expect(decisions()).resolves.toStrictEqual([
      own,
      { ...change, trackedCaseId: into },
      { ...exclusion, trackedCaseId: into },
    ]);
  });

  it('[SUI-17] [CL-SUI-16] ties the exit to the first detected event of the emptied events, in their order of recording, past an imported one', async () => {
    const emptied = await emptiedCase(MEASURED, FROZEN_DECREASE);
    const surviving = await survivingCase();
    const later = await detectedIn(surviving.caseId, CREATED + HOUR_MS);
    const earlier = await detectedIn(surviving.caseId);
    const imported = await importedIn(surviving.caseId);
    const emptiedEventIds = [imported, earlier, later];

    await regroupAt(AFTER, {
      emptiedCaseId: emptied.caseId,
      emptiedEventIds,
      survivingCaseId: surviving.caseId,
    });

    await expect(exits()).resolves.toStrictEqual([exitOf(earlier, 'probable_profile', -0.5)]);
  });

  it('[SUI-17] [CL-SUI-16] ties the exit to a calendar-derived event, and writes no gap for a case measured without one', async () => {
    const { case: birthday, event } = await insertCalendarCase(db, {
      playerId: P01,
      derivedGameId: gameId,
      createdAt: CREATED,
    });
    await db
      .update(cases)
      .set({ measuredGameId: gameId, ...PENDING })
      .where(eq(cases.id, birthday.id));
    await insertTrackedCase(db, { caseId: birthday.id, overrides: LATE_TREND });
    const overrides = { eventTypeId: BIRTHDAY };
    const surviving = await insertAwaitingCase(db, { playerId: P01, overrides });
    await db.update(events).set({ caseId: surviving.id }).where(eq(events.id, event.id));

    await regroup(birthday.id, [event.id], surviving.id);

    await expect(exits()).resolves.toStrictEqual([
      { ...exitOf(event.id, 'general_trend', null), eventTypeId: BIRTHDAY },
    ]);
  });

  it('[SUI-17] [CL-SUI-16] records no exit for a case left with imported events only, the stated limit, and still moves its decisions', async () => {
    const emptied = await emptiedCase(MEASURED, FROZEN_DECREASE);
    const surviving = await survivingCase();
    const imported = await importedIn(surviving.caseId);
    const exclusion = await decided(emptied.trackedCaseId);

    await regroup(emptied.caseId, [imported], surviving.caseId);

    await expect(exits()).resolves.toStrictEqual([]);
    await expect(decisions()).resolves.toStrictEqual([
      { ...exclusion, trackedCaseId: surviving.trackedCaseId },
    ]);
  });

  it('[SUI-17] [CL-SUI-13] [CL-SUI-16] records nothing a millisecond before the start, its decisions moving all the same, and the exit at the start itself', async () => {
    const emptied = await emptiedCase(MEASURED, FROZEN_DECREASE);
    const surviving = await survivingCase();
    const moved = await detectedIn(surviving.caseId);
    const exclusion = await decided(emptied.trackedCaseId);
    const regrouping = {
      emptiedCaseId: emptied.caseId,
      emptiedEventIds: [moved],
      survivingCaseId: surviving.caseId,
    };

    await regroupAt(TIP_OFF - 1, regrouping);
    const before = { exits: await exits(), decisions: await decisions() };
    await regroupAt(TIP_OFF, regrouping);

    expect(before).toStrictEqual({
      exits: [],
      decisions: [{ ...exclusion, trackedCaseId: surviving.trackedCaseId }],
    });
    await expect(exits()).resolves.toStrictEqual([exitOf(moved, 'probable_profile', -0.5)]);
  });

  it('[SUI-17] [CL-SUI-16] records no exit for a case without a measured game, even after its game’s start, and moves its decisions', async () => {
    const emptied = await emptiedCase(NO_GAME);
    const surviving = await survivingCase();
    const moved = await detectedIn(surviving.caseId);
    const exclusion = await decided(emptied.trackedCaseId);

    await regroup(emptied.caseId, [moved], surviving.caseId);

    await expect(exits()).resolves.toStrictEqual([]);
    await expect(decisions()).resolves.toStrictEqual([
      { ...exclusion, trackedCaseId: surviving.trackedCaseId },
    ]);
  });

  it.each([
    {
      name: 'a frozen forecast of decrease, the opposite gap',
      stored: FROZEN_DECREASE,
      overallSubrow: 'probable_profile',
      gap: -0.5,
    },
    {
      name: 'a late forecast from the trend',
      stored: LATE_TREND,
      overallSubrow: 'general_trend',
      gap: 0.5,
    },
    {
      name: 'a forecast settled as none, no sub-row and no gap',
      stored: FROZEN_NONE,
      overallSubrow: null,
      gap: null,
    },
  ] as const)(
    '[SUI-17] [CL-SUI-16] [CL-SUI-20] reads the stored forecast as it is, $name, and no history',
    async ({ stored, overallSubrow, gap }) => {
      await addValues(POSSIBLE, CREATED + HOUR_MS);
      const emptied = await emptiedCase(MEASURED, stored);
      const surviving = await survivingCase();
      const moved = await detectedIn(surviving.caseId);
      vi.mocked(runReads).mockClear();

      await regroup(emptied.caseId, [moved], surviving.caseId);

      await expect(exits()).resolves.toStrictEqual([exitOf(moved, overallSubrow, gap)]);
      expect(runReads).not.toHaveBeenCalled();
    },
  );

  it('[SUI-17] [CL-SUI-16] takes the version in force at the start of a case whose game started before its freeze, the one the refresh freezes for a twin, and writes no version', async () => {
    await addValues(POSSIBLE, CREATED + HOUR_MS);
    await addValues(PROBABLE_DECREASE, TIP_OFF + HOUR_MS);
    const emptied = await emptiedCase();
    const surviving = await survivingCase();
    const moved = await detectedIn(surviving.caseId);
    const [other] = await db
      .select({ id: games.id })
      .from(games)
      .where(ne(games.id, gameId))
      .limit(1);
    const twinGame = required(other).id;
    await db
      .update(games)
      .set({ scheduledStartAt: new Date(TIP_OFF) })
      .where(eq(games.id, twinGame));
    const twin = await emptiedCase({ ...MEASURED, measuredGameId: twinGame });

    await regroup(emptied.caseId, [moved], surviving.caseId);
    const versions = await db
      .select({ effectiveAt: forecastVersions.effectiveAt })
      .from(forecastVersions)
      .where(eq(forecastVersions.trackedCaseId, emptied.trackedCaseId));
    await db.transaction(async (tx) => refreshForecasts(tx));
    const [frozen] = await db
      .select()
      .from(trackedCases)
      .where(eq(trackedCases.id, twin.trackedCaseId));

    await expect(exits()).resolves.toStrictEqual([exitOf(moved, 'possible_profile', 0.5)]);
    expect(versions).toStrictEqual([{ effectiveAt: new Date(CREATED) }]);
    expect(frozen).toMatchObject({
      forecastState: 'frozen',
      forecastSource: 'player_profile',
      forecastLevel: 'possible',
      forecastDirection: 'increase',
    });
  });

  it('[SUI-17] [CL-SUI-16] reads the stored versions alone of a case that the refresh does not follow, which had no forecast at the start', async () => {
    await addValues(POSSIBLE, CREATED + HOUR_MS);
    const emptied = await emptiedCase(UNAVAILABLE);
    const surviving = await survivingCase();
    const moved = await detectedIn(surviving.caseId);

    await regroup(emptied.caseId, [moved], surviving.caseId);

    await expect(exits()).resolves.toStrictEqual([exitOf(moved, null, null)]);
  });

  it('[SUI-17] [CL-SUI-16] records nothing for an emptied case that is not tracked', async () => {
    const overrides = { ...MEASURED, measuredGameId: gameId, origin: 'historical' } as const;
    const emptied = await insertAwaitingCase(db, { playerId: P01, overrides });
    const surviving = await survivingCase();
    const moved = await detectedIn(surviving.caseId);

    await regroup(emptied.id, [moved], surviving.caseId);

    await expect(exits()).resolves.toStrictEqual([]);
  });

  it('[SUI-17] [CL-SUI-16] records the exit into a historical surviving case, whose decisions cascade with the emptied case', async () => {
    const emptied = await emptiedCase(MEASURED, FROZEN_DECREASE);
    const surviving = await survivingCase(false);
    const moved = await detectedIn(surviving.caseId);
    const exclusion = await decided(emptied.trackedCaseId);

    await regroup(emptied.caseId, [moved], surviving.caseId);
    const kept = await decisions();
    await db.delete(cases).where(eq(cases.id, emptied.caseId));

    expect(kept).toStrictEqual([exclusion]);
    await expect(exits()).resolves.toStrictEqual([exitOf(moved, 'probable_profile', -0.5)]);
    await expect(decisions()).resolves.toStrictEqual([]);
  });

  it('[SUI-17] [CL-SUI-16] moves the decisions to the surviving case of a write that scattered the events, the exit tied to an event of another case', async () => {
    const emptied = await emptiedCase(MEASURED, FROZEN_DECREASE);
    const surviving = await survivingCase();
    const imported = await importedIn(surviving.caseId);
    const other = await survivingCase();
    const detected = await detectedIn(other.caseId);
    const exclusion = await decided(emptied.trackedCaseId);

    await regroup(emptied.caseId, [imported, detected], surviving.caseId);

    await expect(exits()).resolves.toStrictEqual([exitOf(detected, 'probable_profile', -0.5)]);
    await expect(decisions()).resolves.toStrictEqual([
      { ...exclusion, trackedCaseId: surviving.trackedCaseId },
    ]);
  });

  it('[SUI-17] [CL-SUI-16] records the exit and moves the decisions in a real recalculation run that regroups a calendar-derived birthday', async () => {
    const { case: birthday, event } = await insertCalendarCase(db, {
      playerId: P01,
      derivedGameId: gameId,
      createdAt: CREATED,
    });
    await db
      .update(cases)
      .set({ measuredGameId: gameId, ...PENDING })
      .where(eq(cases.id, birthday.id));
    const emptied = await insertTrackedCase(db, { caseId: birthday.id, overrides: LATE_TREND });
    const exclusion = await decided(emptied.id);
    const afterTipOff = gt(games.scheduledStartAt, new Date(TIP_OFF));
    const [next] = await db
      .select({ id: games.id, day: games.gameDayOn })
      .from(boxScores)
      .innerJoin(games, eq(games.id, boxScores.gameId))
      .where(and(eq(boxScores.playerId, P01), afterTipOff))
      .orderBy(asc(games.scheduledStartAt))
      .limit(1);
    const nextGame = required(next);
    const kept = await insertAwaitingCase(db, {
      playerId: P01,
      overrides: { ...PENDING, eventTypeId: BIRTHDAY, measuredGameId: nextGame.id },
    });
    const into = await insertTrackedCase(db, { caseId: kept.id });
    await db
      .update(events)
      .set({ derivedGameId: nextGame.id, referenceDateOn: nextGame.day })
      .where(eq(events.id, event.id));
    clock.advance(AFTER - clock.now());
    const scope = { kind: 'event_or_case_change', playerIds: [P01] } as const;
    await db.transaction(async (tx) =>
      requestRecalculation(tx, scope, 'event_corrected_or_removed'),
    );
    const ctx = { db, budget: { endsAt: toEpochMs(AFTER + HOUR_MS) } };

    let progress = await processRecalculationJobs(ctx, [moveCaseReferences]);
    while (progress.ok && progress.value.kind === 'more') {
      progress = await processRecalculationJobs(ctx, [moveCaseReferences]);
    }

    expect(progress).toStrictEqual(ok({ kind: 'done' }));
    await expect(
      db.select({ id: cases.id }).from(cases).where(eq(cases.id, birthday.id)),
    ).resolves.toStrictEqual([]);
    await expect(exits()).resolves.toStrictEqual([
      { ...exitOf(event.id, 'general_trend', null), eventTypeId: BIRTHDAY },
    ]);
    await expect(decisions()).resolves.toStrictEqual([{ ...exclusion, trackedCaseId: into.id }]);
  });
});
