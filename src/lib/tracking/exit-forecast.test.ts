import { eq, ne } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  createTestDatabase,
  forecastVersions,
  games,
  profileValueVersions,
  regroupingExits,
  trackedCases,
} from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertAwaitingCase,
  insertBoxScores,
  insertDetectedEvent,
  insertEventType,
  insertForecastVersion,
  insertLeagueSeason,
  insertPlayer,
  insertProfile,
  insertTrackedCase,
  insertTrend,
  leaguePlayerId,
  MEDIA_STORM,
  readInStorageOrder,
  teamOneGameOn,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { refreshForecasts } from './forecasts';
import { runReads } from './late-forecast';
import { moveCaseReferences } from './references';
import { required } from './stored-values';

import type { cases, Database } from '@/lib/db';
import type { FixedClock } from '@/lib/time';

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
// Two values of a historical-only profile or trend, as a recalculation writes them, each with
// the forecast that a version stored from it holds.
const POSSIBLE = {
  values: {
    validCount: 6,
    meanGap: 0.85,
    verdictLevel: 'possible',
    verdictDirection: 'increase',
    profileConfidence: 'medium',
  },
  forecast: {
    source: 'player_profile',
    level: 'possible',
    direction: 'increase',
    announcedMeanGap: 0.85,
    caseCount: 6,
    profileConfidence: 'medium',
  },
} as const;
const PROBABLE_DECREASE = {
  values: {
    validCount: 12,
    meanGap: -0.4,
    verdictLevel: 'probable',
    verdictDirection: 'decrease',
    profileConfidence: 'high',
  },
  forecast: {
    source: 'player_profile',
    level: 'probable',
    direction: 'decrease',
    announcedMeanGap: -0.4,
    caseCount: 12,
    profileConfidence: 'high',
  },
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

describe('the forecast that a regrouping exit keeps', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  type CaseColumns = Partial<typeof cases.$inferInsert>;
  type TrackedColumns = Partial<typeof trackedCases.$inferInsert>;
  type Values = typeof POSSIBLE | typeof PROBABLE_DECREASE;
  /** A value version: whose it is, its values, its effective instant and its job's instant. */
  type ValueVersion = readonly ['pair' | 'trend', Values, number, number];
  let db: Database;
  let clock: FixedClock;
  let gameId: number;
  let profileId: number;
  let trendId: number;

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
  /**
   * The versions of his historical-only profile, or of the type's trend, that jobs wrote: at
   * their effective instant, or later when a replacement dates one back (CL-SEN-18).
   */
  const addHistory = async (history: readonly ValueVersion[]) => {
    for (const [subject, { values }, effectiveAt, recordedAt] of history) {
      await db.insert(profileValueVersions).values({
        ...(subject === 'pair'
          ? { sensitivityProfileId: profileId, validCaseThreshold: THRESHOLD }
          : { generalTrendId: trendId }),
        ...values,
        effectiveAt: new Date(effectiveAt),
        recordedAt: new Date(recordedAt),
      });
    }
  };
  /** The versions that a refresh stored on the tracked case, written in the order given. */
  const store = async (trackedCaseId: number, stored: readonly (readonly [Values, number])[]) => {
    for (const [{ forecast }, at] of stored) {
      const overrides = { ...forecast, effectiveAt: new Date(at) };
      await insertForecastVersion(db, { trackedCaseId, overrides });
    }
  };
  /**
   * Regroups the emptied case two hours after the start into another tracked case, which its
   * detected event joined, the rows read as the tables store them unless a read orders them.
   * Gives the exits, the sub-row and the gap alone, all tied to that event.
   */
  const exitsAfterRegrouping = async (emptiedCaseId: number) => {
    const { id: survivingCaseId } = await insertAwaitingCase(db, { playerId: P01 });
    await insertTrackedCase(db, { caseId: survivingCaseId });
    const overrides = { caseId: survivingCaseId };
    const { id: moved } = await insertDetectedEvent(db, { playerId: P01, overrides });
    const regrouping = { emptiedCaseId, emptiedEventIds: [moved], survivingCaseId };
    clock.advance(AFTER - clock.now());
    await readInStorageOrder(db, async (tx) => moveCaseReferences(tx, regrouping));
    const rows = await db.select().from(regroupingExits);
    expect(rows).toMatchObject([{ playerEventId: moved, playerId: P01, eventTypeId: MEDIA_STORM }]);
    return rows.map(({ overallSubrow, gapInForecastDirection }) => [
      overallSubrow,
      gapInForecastDirection,
    ]);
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
    const scope = { view: 'historical_only', caseIds: [] } as const;
    ({ id: profileId } = await insertProfile(db, { playerId: P01, ...scope }));
    ({ id: trendId } = await insertTrend(db, scope));
  }, DATABASE_TEST_TIMEOUT_MS);

  it.each([
    {
      name: 'a frozen forecast of decrease, the opposite gap',
      frozen: FROZEN_DECREASE,
      exit: ['probable_profile', -0.5],
    },
    {
      name: 'a late forecast from the trend',
      frozen: LATE_TREND,
      exit: ['general_trend', 0.5],
    },
    {
      name: 'a forecast settled as none, no sub-row and no gap',
      frozen: FROZEN_NONE,
      exit: [null, null],
    },
  ] as const)(
    '[SUI-17] [CL-SUI-16] [CL-SUI-20] reads the stored forecast as it is, $name, and no history',
    async ({ frozen, exit }) => {
      await addHistory([['pair', POSSIBLE, CREATED + HOUR_MS, CREATED + HOUR_MS]]);
      const { caseId } = await emptiedCase(MEASURED, frozen);
      vi.mocked(runReads).mockClear();

      await expect(exitsAfterRegrouping(caseId)).resolves.toStrictEqual([exit]);

      expect(runReads).not.toHaveBeenCalled();
    },
  );

  // Histories that no refresh has followed.
  it.each<
    Readonly<{
      name: string;
      history: readonly ValueVersion[];
      exit: readonly [string | null, number | null];
      twin: Readonly<Record<string, string | null>>;
    }>
  >([
    {
      name: 'a version before the start, not one effective at the start itself',
      history: [
        ['pair', POSSIBLE, CREATED + HOUR_MS, CREATED + HOUR_MS],
        ['pair', PROBABLE_DECREASE, TIP_OFF, TIP_OFF],
      ],
      exit: ['possible_profile', 0.5],
      twin: { forecastState: 'frozen', forecastLevel: 'possible', forecastDirection: 'increase' },
    },
    {
      name: 'no forecast, not a replacement written after the start and dated back',
      history: [['pair', PROBABLE_DECREASE, CREATED - DAY_MS, TIP_OFF + HOUR_MS]],
      exit: [null, null],
      twin: { forecastState: 'none', forecastLevel: null, forecastDirection: null },
    },
    {
      name: 'no forecast, not the trend of a history whose first profile version came after the start',
      history: [
        ['trend', POSSIBLE, CREATED + HOUR_MS, CREATED + HOUR_MS],
        ['pair', PROBABLE_DECREASE, TIP_OFF + HOUR_MS, TIP_OFF + HOUR_MS],
      ],
      exit: [null, null],
      twin: { forecastState: 'none', forecastLevel: null, forecastDirection: null },
    },
  ])(
    '[SUI-17] [CL-SUI-13] [CL-SUI-16] takes for a case whose game started before its freeze the forecast that the refresh freezes for a twin, $name, and writes no version',
    async ({ history, exit, twin: twinFrozen }) => {
      await addHistory(history);
      const emptied = await emptiedCase();
      const [other] = await db.select().from(games).where(ne(games.id, gameId)).limit(1);
      const twinGame = required(other).id;
      await db
        .update(games)
        .set({ scheduledStartAt: new Date(TIP_OFF) })
        .where(eq(games.id, twinGame));
      const twin = await emptiedCase({ ...MEASURED, measuredGameId: twinGame });

      await expect(exitsAfterRegrouping(emptied.caseId)).resolves.toStrictEqual([exit]);

      const versions = await db
        .select({ effectiveAt: forecastVersions.effectiveAt, source: forecastVersions.source })
        .from(forecastVersions)
        .where(eq(forecastVersions.trackedCaseId, emptied.trackedCaseId));
      await db.transaction(async (tx) => refreshForecasts(tx));
      const [frozen] = await db
        .select()
        .from(trackedCases)
        .where(eq(trackedCases.id, twin.trackedCaseId));
      expect(versions).toStrictEqual([{ effectiveAt: new Date(CREATED), source: 'none' }]);
      expect(frozen).toMatchObject(twinFrozen);
    },
  );

  it.each<
    Readonly<{
      name: string;
      history: readonly ValueVersion[];
      stored: readonly (readonly [Values, number])[];
      exit: readonly [string, number];
    }>
  >([
    {
      name: 'a stored version that already follows the history',
      history: [['pair', POSSIBLE, CREATED + HOUR_MS, CREATED + HOUR_MS]],
      stored: [[POSSIBLE, CREATED + HOUR_MS]],
      exit: ['possible_profile', 0.5],
    },
    {
      name: 'the last of the stored versions by instant, not in the order they were written',
      history: [
        ['pair', POSSIBLE, CREATED + HOUR_MS, CREATED + HOUR_MS],
        ['pair', PROBABLE_DECREASE, CREATED + 2 * HOUR_MS, CREATED + 2 * HOUR_MS],
      ],
      stored: [
        [PROBABLE_DECREASE, CREATED + 2 * HOUR_MS],
        [POSSIBLE, CREATED + HOUR_MS],
      ],
      exit: ['probable_profile', -0.5],
    },
    {
      name: 'the replacement written before the start and dated back to the creation, not the versions it replaces',
      history: [['pair', PROBABLE_DECREASE, CREATED - DAY_MS, CREATED + HOUR_MS]],
      stored: [[POSSIBLE, TIP_OFF]],
      exit: ['probable_profile', -0.5],
    },
  ])(
    '[SUI-17] [CL-SUI-16] [CL-SUI-20] keeps the forecast in force at the start of a case that the refresh follows, $name',
    async ({ history, stored, exit }) => {
      await addHistory(history);
      const emptied = await emptiedCase();
      await store(emptied.trackedCaseId, stored);

      await expect(exitsAfterRegrouping(emptied.caseId)).resolves.toStrictEqual([exit]);
    },
  );

  it('[SUI-17] [CL-SUI-16] brings up to the history the versions of a case whose statistics are pending, which has no gap', async () => {
    await addHistory([['pair', POSSIBLE, CREATED + HOUR_MS, CREATED + HOUR_MS]]);
    const { caseId } = await emptiedCase(PENDING);

    await expect(exitsAfterRegrouping(caseId)).resolves.toStrictEqual([['possible_profile', null]]);
  });

  it('[SUI-17] [CL-SUI-16] reads the stored versions alone of a case that the refresh does not follow, which had no forecast at the start', async () => {
    await addHistory([['pair', POSSIBLE, CREATED + HOUR_MS, CREATED + HOUR_MS]]);
    const { caseId } = await emptiedCase(UNAVAILABLE);

    await expect(exitsAfterRegrouping(caseId)).resolves.toStrictEqual([[null, null]]);
  });

  it('[SUI-17] [CL-SUI-13] [CL-SUI-16] keeps the last stored version strictly before the start of a case that the refresh does not follow', async () => {
    const { caseId, trackedCaseId } = await emptiedCase(UNAVAILABLE);
    await store(trackedCaseId, [
      [POSSIBLE, CREATED + HOUR_MS],
      [PROBABLE_DECREASE, TIP_OFF],
    ]);

    await expect(exitsAfterRegrouping(caseId)).resolves.toStrictEqual([['possible_profile', null]]);
  });
});
