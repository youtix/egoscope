import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  alertSheetSections,
  alertSheetSnapshots,
  createTestDatabase,
  eventTypes,
  generalTrends,
  recalculationJobs,
  sensitivityProfiles,
} from '@/lib/db';
import { getProfile, getTrend } from '@/lib/sensitivity';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertAlertSheet,
  insertAwaitingCase,
  insertDetectedEvent,
  insertEventType,
  insertImport,
  insertPlayer,
  insertProfile,
  insertRequest,
  insertSheetSection,
  insertTrend,
  MEDIA_STORM,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { didCompleteSection, freezeSection } from './snapshot-detail';

import type { Database } from '@/lib/db';

const AT = toEpochMs(Date.UTC(2026, 10, 8, 17, 0));
const COMPUTED_AT = new Date(Date.UTC(2026, 10, 7, 9, 0));
const AN_HOUR_LATER = new Date(AT + 3_600_000);
const TRADE_REQUEST = 'trade-request';
// Worked example 09, sheet A: the media storm profile of player A, +0.83 on 7 valid cases
// (5 historical, 2 tracked), from +0.07 to +1.59, 2 excluded, a possible increase of low
// confidence, the threshold at 5 cases.
const PROFILE_A = {
  eventCount: 9,
  caseCount: 9,
  validCount: 7,
  historicalValidCount: 5,
  trackedValidCount: 2,
  excludedCount: 2,
  awaitingCount: 0,
  notMeasurableCount: 0,
  groupedEventCount: 0,
  meanGap: 0.83,
  gapDispersion: 0.97,
  rangeLow: 0.07,
  rangeHigh: 1.59,
  verdictLevel: 'possible',
  verdictDirection: 'increase',
  isFragile: false,
  profileConfidence: 'low',
  validCaseThreshold: 5,
  computedAt: COMPUTED_AT,
} as const;
// Its variant B: +1.40 on 2 historical valid cases, from -0.01 to +2.81, inconclusive.
const PROFILE_B = {
  ...PROFILE_A,
  eventCount: 2,
  caseCount: 2,
  validCount: 2,
  historicalValidCount: 2,
  trackedValidCount: 0,
  excludedCount: 0,
  meanGap: 1.4,
  gapDispersion: 2,
  rangeLow: -0.01,
  rangeHigh: 2.81,
  verdictLevel: 'inconclusive',
  verdictDirection: null,
} as const;
const INJURY_RETURN = 'injury_return';
// A profile whose every frozen column differs from the others: 7 valid cases, 4 historical
// and 3 tracked, 2 excluded for an injury return, fragile, below its threshold of 8 cases,
// its confidence stepped down for its fragile verdict.
const PROFILE_C = {
  ...PROFILE_A,
  historicalValidCount: 4,
  trackedValidCount: 3,
  isFragile: true,
  validCaseThreshold: 8,
  confidenceStepDownReasons: ['fragile_verdict'],
  tallyReasons: { awaitingGame: {}, notMeasurable: {}, excluded: { [INJURY_RETURN]: 2 } },
} satisfies Partial<typeof sensitivityProfiles.$inferInsert>;
// Sheet A's general trend: +0.18 on 61 valid cases of 17 players, from -0.08 to +0.44, inconclusive.
const TREND_A = {
  ...PROFILE_A,
  eventCount: 61,
  caseCount: 61,
  validCount: 61,
  historicalValidCount: 50,
  trackedValidCount: 11,
  excludedCount: 0,
  meanGap: 0.18,
  gapDispersion: 1.02,
  rangeLow: -0.08,
  rangeHigh: 0.44,
  verdictLevel: 'inconclusive',
  verdictDirection: null,
  profileConfidence: 'medium',
  distinctPlayerCount: 17,
  topContributorValidCount: 9,
} as const;
// A trend with every key of its detail filled: 4 cases excluded for an injury return, below
// a threshold of 62 cases, its confidence stepped down.
const TREND_C = {
  eventCount: 65,
  caseCount: 65,
  excludedCount: 4,
  validCaseThreshold: 62,
  confidenceStepDownReasons: ['dominant_player'],
  tallyReasons: { awaitingGame: {}, notMeasurable: {}, excluded: { [INJURY_RETURN]: 4 } },
} satisfies Partial<typeof generalTrends.$inferInsert>;
// The snapshot of sheet A's profile and trend, as the sheet keeps them.
const PROFILE_SNAPSHOT_A = {
  kind: 'profile',
  meanGap: 0.83,
  rangeLow: 0.07,
  rangeHigh: 1.59,
  validCount: 7,
  historicalCount: 5,
  trackedCount: 2,
  excludedCount: 2,
  playerCount: null,
  verdictLevel: 'possible',
  verdictDirection: 'increase',
  profileConfidence: 'low',
  fragile: false,
  validCaseThreshold: 5,
  computedAt: COMPUTED_AT,
};
const TREND_SNAPSHOT_A = {
  kind: 'trend',
  meanGap: 0.18,
  rangeLow: -0.08,
  rangeHigh: 0.44,
  validCount: 61,
  historicalCount: null,
  trackedCount: null,
  excludedCount: null,
  playerCount: 17,
  verdictLevel: 'inconclusive',
  verdictDirection: null,
  profileConfidence: 'medium',
  fragile: null,
  validCaseThreshold: null,
  computedAt: COMPUTED_AT,
};

describe('the freeze of a sheet’s section', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let playerId: string;
  let sheetId: number;

  beforeEach(async () => {
    const restoreClock = installFakeClock(fixedClock(AT));
    const database = await createTestDatabase();
    db = database.db;
    await insertEventType(db);
    await insertEventType(db, { id: TRADE_REQUEST, name: 'Trade request' });
    ({ id: playerId } = await insertPlayer(db));
    ({ id: sheetId } = await insertAlertSheet(db, { playerId }));
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  /** The player's media storm profile with `values`. */
  async function profileWith(values: Partial<typeof sensitivityProfiles.$inferInsert>) {
    await insertProfile(db, { playerId });
    await db
      .update(sensitivityProfiles)
      .set(values)
      .where(eq(sensitivityProfiles.playerId, playerId));
  }

  /** The media storm trend with sheet A's values. */
  async function trendA() {
    const trend = await insertTrend(db);
    await db.update(generalTrends).set(TREND_A).where(eq(generalTrends.id, trend.id));
  }

  /** A case of the player `ofPlayer` that holds an event of an earlier sheet version (SEN-46). */
  async function earlierVersionCase(ofPlayer: string) {
    const { id: caseId } = await insertAwaitingCase(db, { playerId: ofPlayer });
    const overrides = { caseId, typeLinkMark: 'to_requalify' } as const;
    await insertDetectedEvent(db, { playerId: ofPlayer, overrides });
  }

  /** The player profiled by a research result covering the media storm, up to `endOn`. */
  async function profiled(endOn = '2026-11-08') {
    const request = await insertRequest(db, { playerId });
    await insertImport(db, {
      request,
      covered: [{ eventTypeId: MEDIA_STORM, startOn: '2023-10-24', endOn }],
    });
  }

  const freeze = async (eventTypeId = MEDIA_STORM) =>
    db.transaction(async (tx) =>
      freezeSection(tx, {
        alertSheetId: sheetId,
        kind: 'initial',
        eventTypeId,
        playerId,
        at: new Date(AT),
      }),
    );

  /** The section written, its state columns only. */
  async function sectionOf(id: number) {
    const [row] = await db.select().from(alertSheetSections).where(eq(alertSheetSections.id, id));
    return {
      profileState: row?.profileState,
      frozenAt: row?.frozenAt,
      profileStatusNotice: row?.profileStatusNotice,
      typeNotCovered: row?.typeNotCovered,
    };
  }

  /** The snapshots of the section, profile first, without their identifiers. */
  async function snapshotsOf(id: number) {
    const table = alertSheetSnapshots;
    return db
      .select({
        kind: table.kind,
        meanGap: table.meanGap,
        rangeLow: table.rangeLow,
        rangeHigh: table.rangeHigh,
        validCount: table.validCount,
        historicalCount: table.historicalCount,
        trackedCount: table.trackedCount,
        excludedCount: table.excludedCount,
        playerCount: table.playerCount,
        verdictLevel: table.verdictLevel,
        verdictDirection: table.verdictDirection,
        profileConfidence: table.profileConfidence,
        fragile: table.fragile,
        validCaseThreshold: table.validCaseThreshold,
        computedAt: table.computedAt,
        detail: table.detail,
      })
      .from(table)
      .where(eq(table.alertSheetSectionId, id))
      .orderBy(asc(table.kind));
  }

  const FROZEN = {
    profileState: 'frozen',
    frozenAt: new Date(AT),
    profileStatusNotice: null,
    typeNotCovered: false,
  };

  it('[ALE-09] [ALE-11] [ALE-19] [CA-ALE-04] freezes the default-view profile and trend exactly as the profiles give them, with their detail', async () => {
    await profiled();
    await profileWith(PROFILE_A);
    await trendA();
    const section = await freeze();
    const profile = await getProfile(db, { playerId, eventTypeId: MEDIA_STORM });
    const trend = profile?.trend;
    expect(await sectionOf(section.id)).toStrictEqual(FROZEN);
    expect(await snapshotsOf(section.id)).toStrictEqual([
      {
        ...PROFILE_SNAPSHOT_A,
        detail: {
          confidenceStepDownReasons: profile?.values.confidenceStepDownReasons,
          earlierVersionCaseCount: 0,
          notices: profile?.notices,
          warnings: profile?.warnings,
          excludedReasons: profile?.values.reasons.excluded,
          isIncomplete: false,
        },
      },
      {
        ...TREND_SNAPSHOT_A,
        detail: {
          confidenceStepDownReasons: trend?.values.confidenceStepDownReasons,
          earlierVersionCaseCount: 0,
          notices: trend?.notices,
          warnings: trend?.warnings,
          excludedReasons: trend?.values.reasons.excluded,
          isIncomplete: false,
        },
      },
    ]);
  });

  it('[ALE-13] [ALE-09] freezes an inconclusive profile like any other: variant B, 2 valid cases', async () => {
    await profiled();
    await profileWith(PROFILE_B);
    const section = await freeze();
    const [snapshot] = await snapshotsOf(section.id);
    expect(await sectionOf(section.id)).toStrictEqual(FROZEN);
    expect([
      snapshot?.validCount,
      snapshot?.meanGap,
      snapshot?.verdictLevel,
      snapshot?.verdictDirection,
    ]).toStrictEqual([2, 1.4, 'inconclusive', null]);
  });

  it('[CL-ALE-09] [CL-ALE-27] [ALE-09] leaves pending, without a snapshot, the section of a player whose profile of the type is being computed', async () => {
    await profiled();
    await trendA();
    await db
      .insert(recalculationJobs)
      .values({ scope: 'import', cause: 'new_cases', playerIds: [playerId] });
    const section = await freeze();
    expect(section.profileState).toBe('pending');
    expect(await sectionOf(section.id)).toStrictEqual({
      profileState: 'pending',
      frozenAt: null,
      profileStatusNotice: null,
      typeNotCovered: false,
    });
    expect(await snapshotsOf(section.id)).toStrictEqual([]);
  });

  it('[ALE-09] [SEN-36] [CL-ALE-27] freezes the last complete values during a recalculation, saying the recalculation is in progress', async () => {
    await profiled();
    await profileWith(PROFILE_A);
    await db
      .insert(recalculationJobs)
      .values({ scope: 'import', cause: 'new_cases', playerIds: [playerId] });
    const section = await freeze();
    expect(await sectionOf(section.id)).toStrictEqual({
      ...FROZEN,
      profileStatusNotice: 'recalculation_in_progress',
    });
    const [snapshot] = await snapshotsOf(section.id);
    expect([snapshot?.kind, snapshot?.meanGap, snapshot?.validCount]).toStrictEqual([
      'profile',
      0.83,
      7,
    ]);
  });

  it('[ALE-09] [CL-ALE-27] says no case is measured yet for a player without a profile of the type, the trend frozen alone', async () => {
    await profiled();
    await trendA();
    const section = await freeze();
    const trend = await getTrend(db, { eventTypeId: MEDIA_STORM });
    expect(await sectionOf(section.id)).toStrictEqual({
      ...FROZEN,
      profileStatusNotice: 'no_measured_case_yet',
    });
    const snapshots = await snapshotsOf(section.id);
    expect(snapshots.map((snapshot) => [snapshot.kind, snapshot.validCount])).toStrictEqual([
      ['trend', 61],
    ]);
    expect(snapshots[0]?.detail).toStrictEqual({
      confidenceStepDownReasons: trend?.values.confidenceStepDownReasons,
      earlierVersionCaseCount: 0,
      notices: trend?.notices,
      warnings: trend?.warnings,
      excludedReasons: trend?.values.reasons.excluded,
      isIncomplete: false,
    });
  });

  it('[ALE-09] [CL-ALE-27] says no case is measured yet for a profile that counts none, its values frozen', async () => {
    await profiled();
    await insertProfile(db, { playerId });
    const section = await freeze();
    expect(await sectionOf(section.id)).toStrictEqual({
      ...FROZEN,
      profileStatusNotice: 'no_measured_case_yet',
    });
    const snapshots = await snapshotsOf(section.id);
    expect(snapshots.map((snapshot) => [snapshot.kind, snapshot.validCount])).toStrictEqual([
      ['profile', 0],
    ]);
  });

  it('[ALE-14] [SEN-46] marks the section of a type that the player’s coverage does not include', async () => {
    await profiled();
    const section = await freeze(TRADE_REQUEST);
    expect(await sectionOf(section.id)).toStrictEqual({
      ...FROZEN,
      profileStatusNotice: 'no_measured_case_yet',
      typeNotCovered: true,
    });
  });

  it('[ALE-14] [SEN-46] keeps in the profile’s detail that the coverage leaves it incomplete', async () => {
    await profiled('2025-06-30');
    await profileWith(PROFILE_A);
    const section = await freeze();
    const [snapshot] = await snapshotsOf(section.id);
    expect(await sectionOf(section.id)).toStrictEqual(FROZEN);
    expect(snapshot?.detail).toMatchObject({ isIncomplete: true });
  });

  it('[ALE-09] [ALE-11] [CA-ALE-04] [SEN-46] freezes each column and each detail key from the field of the profile and of the trend that it copies', async () => {
    await profiled();
    await profileWith(PROFILE_C);
    await trendA();
    await db.update(generalTrends).set(TREND_C).where(eq(generalTrends.eventTypeId, MEDIA_STORM));
    const { id: otherPlayerId } = await insertPlayer(db, { source: 'p02' });
    await earlierVersionCase(playerId);
    await earlierVersionCase(playerId);
    await earlierVersionCase(otherPlayerId);
    await db
      .update(eventTypes)
      .set({ switchedOffCriterion: 'opponent_strength' })
      .where(eq(eventTypes.id, MEDIA_STORM));
    const section = await freeze();
    const shared = {
      notices: ['below_threshold'],
      warnings: [{ kind: 'confounder_not_separable', criterion: 'opponent_strength' }],
      isIncomplete: false,
    };
    expect(await snapshotsOf(section.id)).toStrictEqual([
      {
        ...PROFILE_SNAPSHOT_A,
        historicalCount: 4,
        trackedCount: 3,
        fragile: true,
        validCaseThreshold: 8,
        detail: {
          ...shared,
          confidenceStepDownReasons: ['fragile_verdict'],
          earlierVersionCaseCount: 2,
          excludedReasons: { [INJURY_RETURN]: 2 },
        },
      },
      {
        ...TREND_SNAPSHOT_A,
        detail: {
          ...shared,
          confidenceStepDownReasons: ['dominant_player'],
          earlierVersionCaseCount: 3,
          excludedReasons: { [INJURY_RETURN]: 4 },
        },
      },
    ]);
  });

  it('[ALE-09] [SEN-36] [CL-ALE-27] says the recalculation is in progress before saying that no case is measured yet', async () => {
    await profiled();
    await insertProfile(db, { playerId });
    await db
      .insert(recalculationJobs)
      .values({ scope: 'import', cause: 'new_cases', playerIds: [playerId] });
    const section = await freeze();
    expect(await sectionOf(section.id)).toStrictEqual({
      ...FROZEN,
      profileStatusNotice: 'recalculation_in_progress',
    });
  });

  it('[ALE-14] [SEN-46] freezes the profile of a type that the coverage does not include as not covered, never as incomplete', async () => {
    const request = await insertRequest(db, { playerId });
    const covered = [{ eventTypeId: TRADE_REQUEST, startOn: '2023-10-24', endOn: '2026-11-08' }];
    await insertImport(db, { request, covered });
    await profileWith(PROFILE_A);
    const section = await freeze();
    const [snapshot] = await snapshotsOf(section.id);
    expect(await sectionOf(section.id)).toStrictEqual({ ...FROZEN, typeNotCovered: true });
    expect(snapshot?.detail).toMatchObject({ isIncomplete: false });
  });

  it('[ALE-09] counts an excluded case as a measured one: a profile of excluded cases alone has no notice', async () => {
    await profiled();
    await profileWith({
      eventCount: 2,
      caseCount: 2,
      excludedCount: 2,
      tallyReasons: { awaitingGame: {}, notMeasurable: {}, excluded: { [INJURY_RETURN]: 2 } },
    });
    const section = await freeze();
    expect(await sectionOf(section.id)).toStrictEqual(FROZEN);
  });

  /** Every section of the sheet, whole rows, in the order they were written. */
  const sections = async () =>
    db.select().from(alertSheetSections).orderBy(asc(alertSheetSections.id));

  const didComplete = async (sectionId: number) =>
    db.transaction(async (tx) =>
      didCompleteSection(tx, {
        sectionId,
        eventTypeId: MEDIA_STORM,
        playerId,
        at: AN_HOUR_LATER,
      }),
    );

  it('[ALE-05] [ALE-19] freezes a pending section at the instant its values enter, its addition and the other sections as they were', async () => {
    await profiled();
    await db
      .insert(recalculationJobs)
      .values({ scope: 'import', cause: 'new_cases', playerIds: [playerId] });
    const section = await freeze();
    const overrides = {
      kind: 'later_event',
      eventTypeId: TRADE_REQUEST,
      profileState: 'pending',
      frozenAt: null,
    } as const;
    const other = await insertSheetSection(db, { alertSheetId: sheetId, overrides });
    const [added, untouched] = await sections();
    await db.delete(recalculationJobs).where(eq(recalculationJobs.scope, 'import'));
    await profileWith(PROFILE_A);
    await trendA();
    expect(await didComplete(section.id)).toBe(true);
    expect(await sections()).toStrictEqual([
      { ...added, profileState: 'frozen', frozenAt: AN_HOUR_LATER },
      untouched,
    ]);
    expect(await snapshotsOf(section.id)).toMatchObject([PROFILE_SNAPSHOT_A, TREND_SNAPSHOT_A]);
    expect(await snapshotsOf(other.id)).toStrictEqual([]);
  });

  it('[ALE-05] [CL-ALE-27] writes nothing and says so while the profile is still being computed', async () => {
    await profiled();
    await trendA();
    await db
      .insert(recalculationJobs)
      .values({ scope: 'import', cause: 'new_cases', playerIds: [playerId] });
    const section = await freeze();
    const added = await sections();
    expect(await didComplete(section.id)).toBe(false);
    expect(await sections()).toStrictEqual(added);
    expect(await snapshotsOf(section.id)).toStrictEqual([]);
  });
});
