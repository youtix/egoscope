import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import {
  caseCategoryChanges,
  cases,
  createTestDatabase,
  trackedCaseDecisions,
  trackedCases,
  trackedGameResults,
} from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertAwaitingCase,
  insertBoxScores,
  insertCategoryChange,
  insertDetectedTrackedCase,
  insertEventType,
  insertForecastVersion,
  insertLeagueSeason,
  insertPlayer,
  insertTrackedCase,
  insertTrackedDecision,
  insertTrackedGameResult,
  leaguePlayerId,
  MEDIA_STORM,
  readInStorageOrder,
  teamOneGameOn,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { results, trackedCase, trackedCasesOfPlayer } from './queries';

import type { Database } from '@/lib/db';
import type { Forecast } from '@/lib/stats-engine';
import type { EpochMs } from '@/lib/time';

// Sunday 8 November 2026, noon in New York: the league's 2026-27 season is played up to the
// 7th, and team 1 plays next on the 10th, the 13th and the 16th (the league's README).
const NOW = toEpochMs(Date.UTC(2026, 10, 8, 17, 0));
// The detected event's reference instant and its case's creation, that morning.
const REFERENCE = toEpochMs(Date.UTC(2026, 10, 8, 12, 0));
const CREATED = toEpochMs(Date.UTC(2026, 10, 8, 13, 0));
const HOUR = 3_600_000;
const P01 = leaguePlayerId('p01');
const P02 = leaguePlayerId('p02');
// A case of an imported event, which builds profiles and has no tracked view (SUI-05).
const HISTORICAL = { origin: 'historical' } as const;

const PROFILE_FORECAST: Forecast = {
  source: 'player_profile',
  level: 'probable',
  direction: 'increase',
  announcedMeanGap: 0.8,
  caseCount: 6,
  profileConfidence: 'medium',
};
const TREND_FORECAST: Forecast = {
  source: 'general_trend',
  level: 'possible',
  direction: 'decrease',
  announcedMeanGap: -0.4,
  caseCount: 11,
  profileConfidence: 'low',
};

/** The columns of a forecast version that hold the forecast. */
function versionColumns(forecast: Forecast) {
  const { source, level, direction, announcedMeanGap, caseCount, profileConfidence } = forecast;
  return { source, level, direction, announcedMeanGap, caseCount, profileConfidence };
}

/** The columns of a tracked case that hold its frozen or late forecast. */
function freezeColumns(state: 'frozen' | 'late', forecast: Forecast, frozenAt: EpochMs) {
  return {
    forecastState: state,
    forecastSource: forecast.source,
    forecastLevel: forecast.level,
    forecastDirection: forecast.direction,
    announcedMeanGap: forecast.announcedMeanGap,
    forecastCaseCount: forecast.caseCount,
    forecastProfileConfidence: forecast.profileConfidence,
    forecastFrozenAt: new Date(frozenAt),
  };
}

/**
 * Stores the freeze `columns` on the tracked case, after a version in force an hour before
 * `start` with `before`, a forecast that the freeze would choose at the tip-off but did not.
 */
async function freeze(
  db: Database,
  trackedCaseId: number,
  {
    columns,
    start,
    before,
  }: Readonly<{
    columns: Partial<typeof trackedCases.$inferInsert>;
    start: EpochMs;
    before: Forecast;
  }>,
) {
  await insertForecastVersion(db, {
    trackedCaseId,
    overrides: { effectiveAt: new Date(start - HOUR), ...versionColumns(before) },
  });
  await db.update(trackedCases).set(columns).where(eq(trackedCases.id, trackedCaseId));
}

type CaseOptions = Readonly<{
  playerId?: string;
  createdAt?: EpochMs;
  reference?: EpochMs;
  measuredGameId?: number;
}>;

/** A tracked case of a detected event dated `reference`, created at `createdAt`. */
async function detected(db: Database, options: CaseOptions = {}) {
  const { playerId = P01, createdAt = CREATED, reference = REFERENCE } = options;
  const measured =
    options.measuredGameId === undefined
      ? {}
      : { measuredGameId: options.measuredGameId, statusReason: 'baseline_building' as const };
  return insertDetectedTrackedCase(db, {
    playerId,
    overrides: {
      createdAt: new Date(createdAt),
      computedAt: new Date(createdAt),
      referenceInstantAt: new Date(reference),
      ...measured,
    },
  });
}

/** The identifiers of what was read, in its order. */
const idsOf = (read: readonly Readonly<{ id: number }>[]) => read.map(({ id }) => id);

describe('the tracking read model', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(NOW)));
    const database = await createTestDatabase();
    onTestFinished(database.close);
    ({ db } = database);
    await insertEventType(db);
    await insertLeagueSeason(db, '2026-27');
    await insertPlayer(db);
    await insertBoxScores(db, { playerId: P01, source: 'p01', season: '2026-27' });
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[SUI-03] [SUI-06] [CL-SUI-12] reads a waiting case: its creation, its expected game after the reference instant, recorded in time', async () => {
    const tracked = await detected(db);
    const next = await teamOneGameOn(db, '2026-11-10');
    await expect(trackedCase(db, tracked.caseId)).resolves.toStrictEqual({
      id: tracked.id,
      caseId: tracked.caseId,
      playerId: P01,
      eventTypeId: MEDIA_STORM,
      status: 'awaiting_game',
      createdAt: CREATED,
      expectedGame: next,
      measuredGame: null,
      recordingTiming: 'recorded_in_time',
      forecastVersions: [],
      forecast: null,
      forecastAtTipOff: { tipOffAt: next.scheduledStartAt, forecast: null },
      category: null,
      categoryHistory: [],
      results: [],
      decisions: [],
    });
  });

  it('[SUI-06] [CL-SUI-03] judges the recording timing against the measured game, else the expected game', async () => {
    const expected = await teamOneGameOn(db, '2026-11-10');
    const measured = await teamOneGameOn(db, '2026-11-13');
    const afterExpected = toEpochMs(expected.scheduledStartAt + HOUR);
    const late = await detected(db, { createdAt: afterExpected });
    const moved = await detected(db, {
      createdAt: afterExpected,
      measuredGameId: measured.gameId,
    });
    const lateRead = await trackedCase(db, late.caseId);
    const movedRead = await trackedCase(db, moved.caseId);
    expect(lateRead?.recordingTiming).toBe('recorded_after_tip_off');
    expect(movedRead).toMatchObject({
      expectedGame: expected,
      measuredGame: measured,
      recordingTiming: 'recorded_in_time',
    });
  });

  it('[SUI-06] judges a case created a millisecond before the tip-off in time, and one created at or after it after the tip-off', async () => {
    const { scheduledStartAt: start } = await teamOneGameOn(db, '2026-11-10');
    const timingAt = async (createdAt: number) => {
      const tracked = await detected(db, { createdAt: toEpochMs(createdAt) });
      const read = await trackedCase(db, tracked.caseId);
      return [read?.expectedGame?.scheduledStartAt, read?.recordingTiming];
    };
    const before = await timingAt(start - 1);
    const at = await timingAt(start);
    const after = await timingAt(start + 1);
    expect([before, at, after]).toStrictEqual([
      [start, 'recorded_in_time'],
      [start, 'recorded_after_tip_off'],
      [start, 'recorded_after_tip_off'],
    ]);
  });

  it('[SUI-06] leaves the recording timing undetermined, and no forecast at tip-off, for a case without an event or a game', async () => {
    const row = await insertAwaitingCase(db, { playerId: P01 });
    const tracked = await insertTrackedCase(db, { caseId: row.id });
    await expect(trackedCase(db, row.id)).resolves.toMatchObject({
      id: tracked.id,
      expectedGame: null,
      measuredGame: null,
      recordingTiming: null,
      forecastAtTipOff: null,
    });
  });

  it('[SUI-09] [CL-SUI-03] gives the versions in their order and, while none is frozen, the one in force at the tip-off of the measured game', async () => {
    const measured = await teamOneGameOn(db, '2026-11-13');
    const tracked = await detected(db, { measuredGameId: measured.gameId });
    const beforeStart = toEpochMs(measured.scheduledStartAt - HOUR);
    const atStart = measured.scheduledStartAt;
    const trackedCaseId = tracked.id;
    const atStartVersion = await insertForecastVersion(db, {
      trackedCaseId,
      overrides: { effectiveAt: new Date(atStart), ...versionColumns(TREND_FORECAST) },
    });
    const first = await insertForecastVersion(db, {
      trackedCaseId,
      overrides: { effectiveAt: new Date(CREATED) },
    });
    const beforeStartVersion = await insertForecastVersion(db, {
      trackedCaseId,
      overrides: { effectiveAt: new Date(beforeStart), ...versionColumns(PROFILE_FORECAST) },
    });
    const read = await readInStorageOrder(db, async (tx) => trackedCase(tx, tracked.caseId));
    expect(read?.forecastVersions).toStrictEqual([
      { id: first.id, effectiveAt: CREATED, forecast: null },
      { id: beforeStartVersion.id, effectiveAt: beforeStart, forecast: PROFILE_FORECAST },
      { id: atStartVersion.id, effectiveAt: atStart, forecast: TREND_FORECAST },
    ]);
    expect(read?.forecast).toBeNull();
    expect(read?.forecastAtTipOff).toStrictEqual({ tipOffAt: atStart, forecast: PROFILE_FORECAST });
  });

  it('[SUI-09] [SUI-10] gives a frozen or late forecast with its source and freeze instant, and no forecast at tip-off', async () => {
    // A player's cases of one type each measure another game.
    const { scheduledStartAt: start, gameId } = await teamOneGameOn(db, '2026-11-10');
    const frozen = await detected(db, { measuredGameId: gameId });
    await freeze(db, frozen.id, {
      columns: freezeColumns('frozen', PROFILE_FORECAST, start),
      start,
      before: TREND_FORECAST,
    });
    const lateGame = await teamOneGameOn(db, '2026-11-13');
    const late = await detected(db, { measuredGameId: lateGame.gameId });
    const lateAt = toEpochMs(lateGame.scheduledStartAt + HOUR);
    await freeze(db, late.id, {
      columns: freezeColumns('late', TREND_FORECAST, lateAt),
      start: lateGame.scheduledStartAt,
      before: PROFILE_FORECAST,
    });
    const frozenRead = await trackedCase(db, frozen.caseId);
    const lateRead = await trackedCase(db, late.caseId);
    expect(
      [frozenRead, lateRead].map((read) => ({
        forecast: read?.forecast,
        forecastAtTipOff: read?.forecastAtTipOff,
      })),
    ).toStrictEqual([
      {
        forecast: { state: 'frozen', forecast: PROFILE_FORECAST, frozenAt: start },
        forecastAtTipOff: null,
      },
      {
        forecast: { state: 'late', forecast: TREND_FORECAST, frozenAt: lateAt },
        forecastAtTipOff: null,
      },
    ]);
  });

  it('[SUI-08] [CL-SUI-05] gives a forecast frozen without a forecast, with whether a late one is awaited', async () => {
    const { scheduledStartAt: start, gameId: measuredGameId } = await teamOneGameOn(
      db,
      '2026-11-10',
    );
    const tracked = await detected(db, { measuredGameId });
    await freeze(db, tracked.id, {
      columns: {
        forecastState: 'none',
        forecastSource: 'none',
        forecastFrozenAt: new Date(start),
        awaitingLateForecast: true,
      },
      start,
      before: PROFILE_FORECAST,
    });
    const read = await trackedCase(db, tracked.caseId);
    expect(read?.forecast).toStrictEqual({
      state: 'none',
      frozenAt: start,
      awaitingLateForecast: true,
    });
    expect(read?.forecastAtTipOff).toBeNull();
  });

  it('[SUI-21] [SUI-22] gives the category with its history in the order of the changes', async () => {
    const tracked = await detected(db);
    const trackedCaseId = tracked.id;
    const later = toEpochMs(NOW + HOUR);
    await insertCategoryChange(db, {
      trackedCaseId,
      overrides: {
        changedAt: new Date(later),
        category: 'refuted',
        normalizedGap: -1.4,
        gapStatus: 'final',
      },
    });
    const confirmed = await insertCategoryChange(db, {
      trackedCaseId,
      overrides: { category: 'confirmed', normalizedGap: 1.2, gapStatus: 'provisional' },
    });
    await insertCategoryChange(db, {
      trackedCaseId,
      overrides: { category: null, normalizedGap: null, gapStatus: null },
    });
    // Rewriting the first change of the instant stores it last: only its id puts it first.
    await db
      .update(caseCategoryChanges)
      .set({ normalizedGap: 1.2 })
      .where(eq(caseCategoryChanges.id, confirmed.id));
    await db
      .update(trackedCases)
      .set({ category: 'refuted' })
      .where(eq(trackedCases.id, tracked.id));
    const read = await readInStorageOrder(db, async (tx) => trackedCase(tx, tracked.caseId));
    expect(read?.category).toBe('refuted');
    expect(read?.categoryHistory).toStrictEqual([
      { changedAt: NOW, category: 'confirmed', normalizedGap: 1.2, gapStatus: 'provisional' },
      { changedAt: NOW, category: null, normalizedGap: null, gapStatus: null },
      { changedAt: later, category: 'refuted', normalizedGap: -1.4, gapStatus: 'final' },
    ]);
  });

  it('[SUI-17] [CL-SUI-10] [CL-SUI-19] gives the decisions in their recording order, each with its post-tip-off position', async () => {
    const expected = await teamOneGameOn(db, '2026-11-10');
    const tracked = await detected(db);
    const trackedCaseId = tracked.id;
    const afterStart = toEpochMs(expected.scheduledStartAt + HOUR);
    const beforeStart = toEpochMs(expected.scheduledStartAt - HOUR);
    const exit = await insertTrackedDecision(db, {
      trackedCaseId,
      overrides: { decidedAt: new Date(afterStart) },
    });
    const entry = await insertTrackedDecision(db, {
      trackedCaseId,
      overrides: { kind: 'case_reinstated', effect: 'entry', decidedAt: new Date(beforeStart) },
    });
    const replacedStart = toEpochMs(beforeStart - HOUR);
    const change = await insertTrackedDecision(db, {
      trackedCaseId,
      overrides: {
        kind: 'reference_date_corrected',
        effect: 'measured_game_change',
        decidedAt: new Date(beforeStart),
        replacedGameStartAt: new Date(replacedStart),
      },
    });
    // Rewriting the first decision stores it after the others: only its id puts it first.
    await db
      .update(trackedCaseDecisions)
      .set({ decidedAt: new Date(afterStart) })
      .where(eq(trackedCaseDecisions.id, exit.id));
    const read = await readInStorageOrder(db, async (tx) => trackedCase(tx, tracked.caseId));
    const ofDecision = { playerEventId: null, replacedGameStartAt: null };
    expect(read?.decisions).toStrictEqual([
      {
        id: exit.id,
        kind: 'case_excluded',
        effect: 'exit',
        ...ofDecision,
        decidedAt: afterStart,
        isPostTipOff: true,
      },
      {
        id: entry.id,
        kind: 'case_reinstated',
        effect: 'entry',
        ...ofDecision,
        decidedAt: beforeStart,
        isPostTipOff: false,
      },
      {
        id: change.id,
        kind: 'reference_date_corrected',
        effect: 'measured_game_change',
        playerEventId: null,
        decidedAt: beforeStart,
        replacedGameStartAt: replacedStart,
        isPostTipOff: true,
      },
    ]);
  });

  it('[SUI-19] [SUI-20] gives the transmitted results of the case in the order of their transmission', async () => {
    const tracked = await detected(db);
    const trackedCaseId = tracked.id;
    const later = toEpochMs(NOW + HOUR);
    const final = await insertTrackedGameResult(db, {
      trackedCaseId,
      overrides: { transmittedAt: new Date(later), content: { kind: 'final' } },
    });
    const indicative = await insertTrackedGameResult(db, {
      trackedCaseId,
      overrides: { kind: 'indicative', content: { kind: 'indicative' } },
    });
    const read = await readInStorageOrder(db, async (tx) => trackedCase(tx, tracked.caseId));
    const ofCase = { trackedCaseId, caseId: tracked.caseId };
    expect(read?.results).toStrictEqual([
      {
        id: indicative.id,
        ...ofCase,
        kind: 'indicative',
        transmittedAt: NOW,
        content: { kind: 'indicative' },
      },
      { id: final.id, ...ofCase, kind: 'final', transmittedAt: later, content: { kind: 'final' } },
    ]);
  });

  describe('a historical case and the reads of a player', () => {
    it('[SUI-05] gives no tracked view of a historical case', async () => {
      const historical = await insertAwaitingCase(db, { playerId: P01, overrides: HISTORICAL });
      await expect(trackedCase(db, historical.id)).resolves.toBeNull();
    });

    it('[SUI-03] [SUI-05] lists the tracked cases of a player in their order of creation, those of one instant in their recording order, each with the first game strictly after its reference, his historical ones left out', async () => {
      await insertPlayer(db, { source: 'p02' });
      const next = await teamOneGameOn(db, '2026-11-10');
      const atStart = next.scheduledStartAt;
      const later = await detected(db, {
        createdAt: toEpochMs(atStart + HOUR),
        reference: atStart,
      });
      await detected(db, { playerId: P02 });
      const earlier = await detected(db);
      // Created at the same instant, as the cases that one detection pass routes.
      const sameInstant = await detected(db);
      await insertAwaitingCase(db, { playerId: P01, overrides: HISTORICAL });
      // Rewriting the first case of the instant stores it last: only its id puts it first.
      await db
        .update(cases)
        .set({ createdAt: new Date(CREATED) })
        .where(eq(cases.id, earlier.caseId));
      await db.update(trackedCases).set({ category: null }).where(eq(trackedCases.id, earlier.id));
      const read = await readInStorageOrder(db, async (tx) => trackedCasesOfPlayer(tx, P01));
      const following = await teamOneGameOn(db, '2026-11-13');
      expect(read.map(({ id, expectedGame }) => [id, expectedGame])).toStrictEqual([
        [earlier.id, next],
        [sameInstant.id, next],
        [later.id, following],
      ]);
      await expect(trackedCasesOfPlayer(db, leaguePlayerId('p03'))).resolves.toStrictEqual([]);
    });

    it('[SUI-19] [CL-SUI-09] reads the transmitted results by identifier, of a case or of a player', async () => {
      await insertPlayer(db, { source: 'p02' });
      const own = await detected(db);
      const other = await detected(db);
      const ofP02 = await detected(db, { playerId: P02 });
      const ownResult = await insertTrackedGameResult(db, { trackedCaseId: own.id });
      const otherResult = await insertTrackedGameResult(db, { trackedCaseId: other.id });
      const p02Result = await insertTrackedGameResult(db, { trackedCaseId: ofP02.id });
      // Rewriting the first result stores it last: only its id puts it first of the instant.
      await db
        .update(trackedGameResults)
        .set({ content: {} })
        .where(eq(trackedGameResults.id, ownResult.id));
      const read = await readInStorageOrder(db, async (tx) => ({
        byIds: await results(tx, { resultIds: [p02Result.id, ownResult.id] }),
        ofCase: await results(tx, { caseId: other.caseId }),
        ofP02: await results(tx, { playerId: P02 }),
        ofP01: await results(tx, { playerId: P01 }),
      }));
      expect(idsOf(read.byIds)).toStrictEqual([ownResult.id, p02Result.id]);
      expect(idsOf(read.ofCase)).toStrictEqual([otherResult.id]);
      expect(idsOf(read.ofP02)).toStrictEqual([p02Result.id]);
      expect(idsOf(read.ofP01)).toStrictEqual([ownResult.id, otherResult.id]);
    });
  });
});
