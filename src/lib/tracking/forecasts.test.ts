import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import {
  cases,
  createTestDatabase,
  forecastVersions,
  games,
  profileValueVersions,
  trackedCases,
} from '@/lib/db';
import { purgeValueVersions } from '@/lib/sensitivity';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertAwaitingCaseWithEvent,
  insertBoxScores,
  insertEventType,
  insertForecastVersion,
  insertLeagueSeason,
  insertPlayer,
  insertProfile,
  insertTrackedCase,
  insertTrend,
  leaguePlayerId,
  readInStorageOrder,
  teamOneGameOn,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { forecastAtStart, refreshForecasts } from './forecasts';
import { trackedCase } from './queries';
import { versionOf } from './stored-forecast';
import { required } from './stored-values';

import type { Database } from '@/lib/db';
import type { CaseStatus, CaseStatusReason } from '@/lib/sensitivity';
import type { FixedClock } from '@/lib/time';

const P01 = leaguePlayerId('p01');
const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
// His game of 10 November, at 19:30 in New York, and his case, detected two days before.
const TIP_OFF = toEpochMs(Date.UTC(2026, 10, 11, 0, 30));
const CREATED = toEpochMs(TIP_OFF - 2 * DAY_MS);
// The case threshold of the pair's calculations (SEN-31).
const THRESHOLD = 6;
// Values of a historical-only profile or trend, as a recalculation writes them.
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
const PROBABLE_DECREASE = {
  validCount: 12,
  meanGap: -0.4,
  verdictLevel: 'probable',
  verdictDirection: 'decrease',
  profileConfidence: 'high',
} as const;
// The forecast of the possible profile, and the forecasts that the versions hold, written as
// `versionsOf` gives them.
const POSSIBLE_FORECAST = {
  source: 'player_profile',
  level: 'possible',
  direction: 'increase',
  announcedMeanGap: 0.85,
  caseCount: 6,
  profileConfidence: 'medium',
} as const;
const PROFILE_POSSIBLE = 'player_profile possible increase 0.85 6 medium';
const TREND_POSSIBLE = 'general_trend possible increase 0.85 6 medium';
const PROFILE_PROBABLE_DECREASE = 'player_profile probable decrease -0.4 12 high';
// What file 08 writes once his game is measured: a valid case (SEN-07).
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
// His case once its statistics are pending after the game: the measured game is not established.
const PENDING = { status: 'awaiting_game', statusReason: 'statistics_pending' } as const;
/** His case held at a game for `statusReason`. */
const held = (status: CaseStatus, statusReason: CaseStatusReason) => ({ status, statusReason });
// His case once no game of his falls within the window: the walk reached none (CL-SEN-05).
const NO_GAME = { ...held('not_measurable', 'no_game_within_window'), measuredGameId: null };
const FROZEN_POSSIBLE = {
  forecastState: 'frozen',
  forecastSource: 'player_profile',
  forecastLevel: 'possible',
  forecastDirection: 'increase',
  announcedMeanGap: 0.85,
  forecastCaseCount: 6,
  forecastProfileConfidence: 'medium',
  forecastFrozenAt: TIP_OFF,
  awaitingLateForecast: false,
} as const;
// A forecast settled without forecast against his game's start.
const NONE_AT_TIP_OFF = {
  forecastState: 'none',
  forecastSource: 'none',
  forecastFrozenAt: TIP_OFF,
} as const;
// What the run after his game gives his case by the state that file 08 gave it: the versions
// it adds, the forecast it freezes, and the value versions that the daily purge then deletes.
const AFTER_THE_GAME = {
  frozen: { versionsAdded: 1, forecastState: 'frozen', purged: 1 },
  awaiting: { versionsAdded: 1, forecastState: null, purged: 0 },
  left: { versionsAdded: 0, forecastState: null, purged: 1 },
} as const;
const NO_REFRESH = {
  versionsAdded: 0,
  versionsRemoved: 0,
  frozen: 0,
  frozenWithoutForecast: 0,
  late: 0,
  lateWithoutForecast: 0,
};

describe('the forecasts of tracked cases', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let clock: FixedClock;
  let gameId: number;
  let profileId: number;
  let trendId: number;

  /**
   * His tracked case created at `createdAt` from an article published an hour earlier unless
   * `publishedAt` says otherwise, with version 1, without forecast, at that instant unless
   * `withVersion` is false.
   */
  const trackedCaseAt = async (
    createdAt: number,
    { withVersion = true, publishedAt = toEpochMs(createdAt - HOUR_MS) } = {},
  ) => {
    const written = await insertAwaitingCaseWithEvent(db, {
      playerId: P01,
      createdAt: toEpochMs(createdAt),
      publishedAt,
    });
    const tracked = await insertTrackedCase(db, { caseId: written.case.id });
    if (withVersion) {
      await insertForecastVersion(db, {
        trackedCaseId: tracked.id,
        overrides: { effectiveAt: new Date(createdAt) },
      });
    }
    return { caseId: written.case.id, trackedCaseId: tracked.id };
  };
  /**
   * A version of the pair's historical-only profile, or of the type's trend, effective at `at`,
   * written by a job at that instant, or at `jobAt` for the one version of a replacement, which
   * first removes every other version of the list.
   */
  const addValues = async (
    subject: 'pair' | 'trend',
    values: typeof INCONCLUSIVE | typeof POSSIBLE | typeof PROBABLE_DECREASE,
    at: number | Readonly<{ at: number; jobAt: number }>,
  ) => {
    const [owner, ownerId] =
      subject === 'pair'
        ? [profileValueVersions.sensitivityProfileId, profileId]
        : [profileValueVersions.generalTrendId, trendId];
    const { at: effectiveAt, jobAt } = typeof at === 'number' ? { at, jobAt: at } : at;
    if (typeof at !== 'number') {
      await db.delete(profileValueVersions).where(eq(owner, ownerId));
    }
    await db.insert(profileValueVersions).values({
      ...(subject === 'pair'
        ? { sensitivityProfileId: profileId, validCaseThreshold: THRESHOLD }
        : { generalTrendId: trendId }),
      ...values,
      effectiveAt: new Date(effectiveAt),
      recordedAt: new Date(jobAt),
    });
  };
  /**
   * The state file 08 gives his case, `MEASURED` by default, at his game of 10 November unless
   * `state` says otherwise.
   */
  const caseNow = async (caseId: number, state: Partial<typeof cases.$inferInsert> = MEASURED) =>
    db
      .update(cases)
      .set({ measuredGameId: gameId, ...state })
      .where(eq(cases.id, caseId));
  /** The refresh run at `at`, in a transaction of its own. */
  const runAt = async (at: number) => {
    clock.advance(at - clock.now());
    return db.transaction(async (tx) => refreshForecasts(tx));
  };
  /** The stored versions of a tracked case, by instant, each with its forecast written out. */
  const versionsOf = async (trackedCaseId: number) => {
    const rows = await db
      .select()
      .from(forecastVersions)
      .where(eq(forecastVersions.trackedCaseId, trackedCaseId))
      .orderBy(asc(forecastVersions.effectiveAt));
    return rows.map((row) => {
      const { forecast, effectiveAt } = versionOf(row);
      return [effectiveAt, forecast === null ? 'none' : Object.values(forecast).join(' ')];
    });
  };
  /**
   * The stored row of a tracked case, its freeze instant in milliseconds: a test matches every
   * column of the stored forecast against it.
   */
  const freezeOf = async (trackedCaseId: number) => {
    const [row] = await db.select().from(trackedCases).where(eq(trackedCases.id, trackedCaseId));
    const stored = required(row);
    return { ...stored, forecastFrozenAt: stored.forecastFrozenAt?.getTime() ?? null };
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
    ({ id: trendId } = await insertTrend(db, { view: 'historical_only', caseIds: [] }));
  }, DATABASE_TEST_TIMEOUT_MS);

  describe('the versions of an unfrozen case', () => {
    it('[SUI-09] [CL-SUI-03] follows each change of the historical profile at its own instant, whatever the run, and keeps what it stored', async () => {
      const { trackedCaseId } = await trackedCaseAt(CREATED);
      const [first] = await db.select().from(forecastVersions);
      await addValues('pair', POSSIBLE, CREATED + HOUR_MS);

      await expect(runAt(CREATED + 5 * HOUR_MS)).resolves.toStrictEqual({
        ...NO_REFRESH,
        versionsAdded: 1,
      });
      await expect(runAt(CREATED + 6 * HOUR_MS)).resolves.toStrictEqual(NO_REFRESH);

      await expect(versionsOf(trackedCaseId)).resolves.toStrictEqual([
        [CREATED, 'none'],
        [CREATED + HOUR_MS, PROFILE_POSSIBLE],
      ]);
      const [kept] = await db
        .select()
        .from(forecastVersions)
        .orderBy(asc(forecastVersions.effectiveAt));
      expect(kept?.id).toBe(first?.id);
    });

    it('[CL-SEN-18] [SUI-09] derives again from the single version of a replacement the versions of a case whose game has not started', async () => {
      const { trackedCaseId } = await trackedCaseAt(CREATED);
      await addValues('pair', POSSIBLE, CREATED + HOUR_MS);
      await runAt(CREATED + 2 * HOUR_MS);
      await addValues('pair', PROBABLE_DECREASE, {
        at: CREATED - DAY_MS,
        jobAt: CREATED + 2 * HOUR_MS + 30 * MINUTE_MS,
      });

      await expect(runAt(CREATED + 3 * HOUR_MS)).resolves.toStrictEqual({
        ...NO_REFRESH,
        versionsAdded: 1,
        versionsRemoved: 2,
      });

      await expect(versionsOf(trackedCaseId)).resolves.toStrictEqual([
        [CREATED, PROFILE_PROBABLE_DECREASE],
      ]);
    });

    it('[CL-SEN-18] [SUI-09] freezes no value that a replacement computed after the start, whatever the runs before it', async () => {
      await addValues('trend', INCONCLUSIVE, CREATED - DAY_MS);
      const { caseId, trackedCaseId } = await trackedCaseAt(CREATED);
      await runAt(CREATED + HOUR_MS);
      await caseNow(caseId, PENDING);
      // Another tracked case of the type, created an hour before the start, dates the trend's
      // one version from its creation; the job ran two hours after the start.
      const jobAt = TIP_OFF + 2 * HOUR_MS;
      await addValues('trend', POSSIBLE, { at: TIP_OFF - HOUR_MS, jobAt });
      await caseNow(caseId);

      await expect(runAt(TIP_OFF + 3 * HOUR_MS)).resolves.toStrictEqual({
        ...NO_REFRESH,
        versionsAdded: 1,
        frozenWithoutForecast: 1,
      });

      await expect(versionsOf(trackedCaseId)).resolves.toStrictEqual([
        [CREATED, 'none'],
        [jobAt, TREND_POSSIBLE],
      ]);
      await expect(freezeOf(trackedCaseId)).resolves.toMatchObject(NONE_AT_TIP_OFF);
    });

    it('[CL-SEN-18] [SUI-09] derives again the versions of a case whose game had not started at the replacement’s job, from a run after the start', async () => {
      const { caseId, trackedCaseId } = await trackedCaseAt(CREATED);
      await addValues('pair', POSSIBLE, CREATED + HOUR_MS);
      await runAt(CREATED + 2 * HOUR_MS);
      await addValues('pair', PROBABLE_DECREASE, {
        at: CREATED,
        jobAt: TIP_OFF - 2 * MINUTE_MS,
      });
      await caseNow(caseId);

      await expect(runAt(TIP_OFF + 3 * MINUTE_MS)).resolves.toStrictEqual({
        ...NO_REFRESH,
        versionsAdded: 1,
        versionsRemoved: 2,
        frozen: 1,
      });

      await expect(versionsOf(trackedCaseId)).resolves.toStrictEqual([
        [CREATED, PROFILE_PROBABLE_DECREASE],
      ]);
      await expect(freezeOf(trackedCaseId)).resolves.toMatchObject({
        forecastState: 'frozen',
        forecastSource: 'player_profile',
        forecastLevel: 'probable',
        forecastDirection: 'decrease',
      });
    });

    it('[CL-SEN-18] [SUI-09] keeps the versions of a started case through the daily purge, after a replacement it has taken', async () => {
      await addValues('trend', POSSIBLE, CREATED - DAY_MS);
      const { caseId, trackedCaseId } = await trackedCaseAt(CREATED);
      await addValues('pair', INCONCLUSIVE, { at: CREATED, jobAt: CREATED + HOUR_MS });
      await runAt(CREATED + 2 * HOUR_MS);
      await addValues('trend', INCONCLUSIVE, TIP_OFF - HOUR_MS);
      await runAt(TIP_OFF - 30 * MINUTE_MS);
      await caseNow(caseId, PENDING);
      const purgeAt = toEpochMs(TIP_OFF + 5 * HOUR_MS);
      await expect(db.transaction(async (tx) => purgeValueVersions(tx, purgeAt))).resolves.toBe(0);

      await expect(runAt(TIP_OFF + 6 * HOUR_MS)).resolves.toStrictEqual(NO_REFRESH);

      await expect(versionsOf(trackedCaseId)).resolves.toStrictEqual([
        [CREATED, TREND_POSSIBLE],
        [TIP_OFF - HOUR_MS, 'none'],
      ]);
    });

    it('[SUI-09] reads the stored versions by instant, not in the order they were written', async () => {
      const { caseId, trackedCaseId } = await trackedCaseAt(CREATED, { withVersion: false });
      await insertForecastVersion(db, {
        trackedCaseId,
        overrides: {
          ...POSSIBLE_FORECAST,
          source: 'general_trend',
          effectiveAt: new Date(CREATED + HOUR_MS),
        },
      });
      await insertForecastVersion(db, {
        trackedCaseId,
        overrides: { effectiveAt: new Date(CREATED) },
      });
      await addValues('trend', POSSIBLE, CREATED + HOUR_MS);
      await addValues('trend', INCONCLUSIVE, TIP_OFF + HOUR_MS);
      await caseNow(caseId, PENDING);
      clock.advance(TIP_OFF + 3 * HOUR_MS - clock.now());

      await readInStorageOrder(db, async (tx) => refreshForecasts(tx));

      await expect(versionsOf(trackedCaseId)).resolves.toStrictEqual([
        [CREATED, 'none'],
        [CREATED + HOUR_MS, TREND_POSSIBLE],
        [TIP_OFF + HOUR_MS, 'none'],
      ]);
    });

    it('[CL-SUI-17] [CL-SUI-18] derives the versions of a case that has none from its creation instant while its game has not started', async () => {
      await addValues('trend', POSSIBLE, CREATED - DAY_MS);
      const { trackedCaseId } = await trackedCaseAt(CREATED, { withVersion: false });

      await runAt(TIP_OFF - HOUR_MS);

      await expect(versionsOf(trackedCaseId)).resolves.toStrictEqual([[CREATED, TREND_POSSIBLE]]);
    });

    it('[CL-SUI-17] [CL-SUI-18] derives none for a case that has none at its game’s start, which then freezes no forecast and awaits none', async () => {
      await addValues('trend', POSSIBLE, CREATED - DAY_MS);
      const { caseId, trackedCaseId } = await trackedCaseAt(CREATED, { withVersion: false });

      await runAt(TIP_OFF);
      await caseNow(caseId);
      await runAt(TIP_OFF + 5 * HOUR_MS);

      await expect(versionsOf(trackedCaseId)).resolves.toStrictEqual([]);
      await expect(freezeOf(trackedCaseId)).resolves.toMatchObject({
        ...NONE_AT_TIP_OFF,
        forecastLevel: null,
        forecastDirection: null,
        announcedMeanGap: null,
        forecastCaseCount: null,
        forecastProfileConfidence: null,
        awaitingLateForecast: false,
      });
    });

    it('[CL-SUI-17] derives the versions of a case that has none at any time while no game is known', async () => {
      await addValues('trend', POSSIBLE, CREATED - DAY_MS);
      // No game of his team follows a reference instant after the stored season.
      const publishedAt = toEpochMs(Date.UTC(2027, 11, 1, 12, 0));
      const { trackedCaseId } = await trackedCaseAt(CREATED, { withVersion: false, publishedAt });

      await runAt(TIP_OFF + 5 * HOUR_MS);

      await expect(versionsOf(trackedCaseId)).resolves.toStrictEqual([[CREATED, TREND_POSSIBLE]]);
    });
  });

  describe('the freeze', () => {
    it.each([
      ['minutes', 10 * 60_000],
      ['days', 3 * DAY_MS],
    ] as const)(
      '[SUI-09] [CA-SUI-05] freezes the profile that an import turned possible before tip-off, not late, from a run %s after it',
      async (_after, delay) => {
        await addValues('pair', INCONCLUSIVE, CREATED - DAY_MS);
        const { caseId, trackedCaseId } = await trackedCaseAt(CREATED);
        await runAt(CREATED + HOUR_MS);
        await addValues('pair', POSSIBLE, TIP_OFF - HOUR_MS);
        await caseNow(caseId);

        await expect(runAt(TIP_OFF + delay)).resolves.toStrictEqual({
          ...NO_REFRESH,
          versionsAdded: 1,
          frozen: 1,
        });

        await expect(freezeOf(trackedCaseId)).resolves.toMatchObject(FROZEN_POSSIBLE);
        await expect(versionsOf(trackedCaseId)).resolves.toStrictEqual([
          [CREATED, 'none'],
          [TIP_OFF - HOUR_MS, PROFILE_POSSIBLE],
        ]);
        await expect(trackedCase(db, caseId)).resolves.toMatchObject({
          forecast: { state: 'frozen', forecast: POSSIBLE_FORECAST, frozenAt: TIP_OFF },
          forecastAtTipOff: null,
        });
      },
    );

    it('[SUI-09] [CL-SUI-03] chooses no change made at the scheduled start itself', async () => {
      const { caseId, trackedCaseId } = await trackedCaseAt(CREATED);
      await addValues('pair', POSSIBLE, TIP_OFF);
      await caseNow(caseId);

      await expect(runAt(TIP_OFF + 5 * HOUR_MS)).resolves.toMatchObject({
        frozenWithoutForecast: 1,
      });

      await expect(freezeOf(trackedCaseId)).resolves.toMatchObject(NONE_AT_TIP_OFF);
    });

    it('[CA-SUI-08] [SUI-09] leaves a frozen forecast and its versions as they are when the profile turns inconclusive after the game', async () => {
      const { caseId, trackedCaseId } = await trackedCaseAt(CREATED);
      await addValues('pair', POSSIBLE, CREATED + HOUR_MS);
      await runAt(CREATED + 2 * HOUR_MS);
      await caseNow(caseId);
      await runAt(TIP_OFF + 5 * HOUR_MS);
      // The owner excludes two of its historical cases: four valid cases, below the threshold.
      await addValues('pair', INCONCLUSIVE, TIP_OFF + DAY_MS);

      await expect(runAt(TIP_OFF + 2 * DAY_MS)).resolves.toStrictEqual(NO_REFRESH);

      await expect(freezeOf(trackedCaseId)).resolves.toMatchObject(FROZEN_POSSIBLE);
      await expect(versionsOf(trackedCaseId)).resolves.toHaveLength(2);
    });

    it('[CA-SUI-09] [SUI-11] keeps a measured valid tracked case, counted in the default view, out of every forecast', async () => {
      const measured = await trackedCaseAt(CREATED);
      await caseNow(measured.caseId);
      const waiting = await trackedCaseAt(TIP_OFF + HOUR_MS);
      const profile = await insertProfile(db, { playerId: P01, caseIds: [measured.caseId] });
      const trend = await insertTrend(db, { caseIds: [measured.caseId] });
      const effectiveAt = new Date(TIP_OFF + 2 * HOUR_MS);
      const owners: Partial<typeof profileValueVersions.$inferInsert>[] = [
        { sensitivityProfileId: profile.id, validCaseThreshold: 1 },
        { generalTrendId: trend.id },
      ];
      await db
        .insert(profileValueVersions)
        .values(owners.map((owner) => ({ ...owner, ...POSSIBLE, validCount: 1, effectiveAt })));

      await runAt(TIP_OFF + 3 * HOUR_MS);

      await expect(versionsOf(waiting.trackedCaseId)).resolves.toStrictEqual([
        [TIP_OFF + HOUR_MS, 'none'],
      ]);
      await expect(freezeOf(measured.trackedCaseId)).resolves.toMatchObject({
        forecastState: 'none',
      });
    });

    it.each([
      ['measured', MEASURED, 'frozen'],
      ['excluded', { ...MEASURED, status: 'excluded' }, 'frozen'],
      ['building its baseline', held('awaiting_game', 'baseline_building'), 'frozen'],
      ['with an insufficient baseline', held('not_measurable', 'insufficient_baseline'), 'frozen'],
      ['with an incomplete box score', held('not_measurable', 'box_score_incomplete'), 'frozen'],
      ['with a suspect box score', held('not_measurable', 'box_score_suspect'), 'frozen'],
      ['awaiting its statistics', PENDING, 'awaiting'],
      ['at a game not played yet', held('awaiting_game', 'game_not_played_yet'), 'awaiting'],
      ['without box score', held('not_measurable', 'box_score_unavailable'), 'left'],
      ['having missed its derived game', held('not_measurable', 'derived_game_missed'), 'left'],
      ['with no game within the window', NO_GAME, 'left'],
    ] as const)(
      '[SUI-09] [CL-SEN-05] [CL-SUI-03] [CL-SEN-18] freezes once the measured game is established, a final game he played, and follows the versions of a case, and keeps their history, only while it awaits that game or has it: case %s',
      async (_state, state, outcome) => {
        await addValues('trend', POSSIBLE, CREATED - DAY_MS);
        const { caseId, trackedCaseId } = await trackedCaseAt(CREATED, { withVersion: false });
        await runAt(CREATED + HOUR_MS);
        await caseNow(caseId, state);
        await addValues('trend', INCONCLUSIVE, TIP_OFF + HOUR_MS);

        const { versionsAdded } = await runAt(TIP_OFF + 5 * HOUR_MS);
        const { forecastState } = await freezeOf(trackedCaseId);
        const purgeAt = toEpochMs(TIP_OFF + 6 * HOUR_MS);
        const purged = await db.transaction(async (tx) => purgeValueVersions(tx, purgeAt));
        // Then file 08 measures his game, as when a box score comes in late: the case is frozen
        // from its stored versions, whatever the purge cut.
        await caseNow(caseId);
        await runAt(TIP_OFF + 7 * HOUR_MS);

        expect({ versionsAdded, forecastState, purged }).toStrictEqual(AFTER_THE_GAME[outcome]);
        await expect(freezeOf(trackedCaseId)).resolves.toMatchObject({
          forecastState: 'frozen',
          forecastSource: 'general_trend',
          forecastFrozenAt: TIP_OFF,
        });
      },
    );
  });

  describe('forecastAtStart', () => {
    it('[CL-SUI-16] [SUI-09] gives the stored frozen or late forecast, none for a stored none, and otherwise the last version before the start', async () => {
      const { trackedCaseId } = await trackedCaseAt(CREATED);
      const rows = await db.select().from(trackedCases).where(eq(trackedCases.id, trackedCaseId));
      const row = required(rows[0]);
      const trendProbable = {
        ...POSSIBLE_FORECAST,
        source: 'general_trend',
        level: 'probable',
      } as const;
      const versions = [
        { effectiveAt: CREATED, forecast: null },
        { effectiveAt: toEpochMs(CREATED + HOUR_MS), forecast: trendProbable },
      ];
      const chosen = { ...row, ...FROZEN_POSSIBLE, forecastFrozenAt: new Date(TIP_OFF) };
      const none = { ...row, ...NONE_AT_TIP_OFF, forecastFrozenAt: new Date(TIP_OFF) };

      expect(forecastAtStart(chosen, versions, TIP_OFF)).toStrictEqual(POSSIBLE_FORECAST);
      expect(
        forecastAtStart({ ...chosen, forecastState: 'late' }, versions, TIP_OFF),
      ).toStrictEqual(POSSIBLE_FORECAST);
      expect(forecastAtStart(none, versions, TIP_OFF)).toBeNull();
      expect(forecastAtStart(row, versions, TIP_OFF)).toStrictEqual(trendProbable);
      expect(forecastAtStart(row, versions, toEpochMs(CREATED + HOUR_MS))).toBeNull();
    });
  });
});
