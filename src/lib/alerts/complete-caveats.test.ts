import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  alertSheetCaveats,
  alertSheets,
  alertSheetSections,
  alertSheetSnapshots,
  alertSheetUpdates,
  createTestDatabase,
  generalTrends,
  recalculationJobs,
  sensitivityProfiles,
} from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertAlertSheet,
  insertAwaitingCase,
  insertDetectedEvent,
  insertEventType,
  insertExpectedGame,
  insertImport,
  insertLeagueSeason,
  insertPlayer,
  insertProfile,
  insertRequest,
  insertSheetCaveat,
  insertSheetEvent,
  insertSheetSection,
  insertSheetSnapshot,
  insertTrend,
  MEDIA_STORM,
  setOwnerParam,
  teamOneGameOn,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { writeCaveats } from './caveat-rows';
import { didCompleteCaveats } from './complete-caveats';
import { sheetCaveatSet } from './produce-caveats';
import { didCompleteSection, freezeSection } from './snapshot-detail';

import type { AlertSheetRow, AlertSheetSectionRow } from './types';
import type { Database } from '@/lib/db';
import type { CaveatKind } from '@/lib/stats-engine';

const HOUR_MS = 3_600_000;
// Sunday 8 November 2026, noon in New York; a section's values enter an hour later.
const AT = toEpochMs(Date.UTC(2026, 10, 8, 17, 0));
const ADDED_AT = new Date(AT);
const ENTERED_AT = new Date(AT + HOUR_MS);
const TRADE_REQUEST = 'trade-request';
const JOB = { scope: 'import', cause: 'new_cases' } as const;
// A profile of 7 valid cases, 5 historical and 2 tracked, a possible increase of medium
// confidence: above the default threshold of 5 valid cases.
const DECIDED = {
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
  profileConfidence: 'medium',
  validCaseThreshold: 5,
} as const;
// Worked example 09, player B: +1.40 on 2 valid cases of the 5 needed, from -0.01 to +2.81.
const PLAYER_B = {
  ...DECIDED,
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
  profileConfidence: 'low',
} as const;
// Player B's type trend: +0.09 on 48 valid cases of 15 players, from -0.20 to +0.38.
const TREND_B = {
  eventCount: 48,
  caseCount: 48,
  validCount: 48,
  historicalValidCount: 48,
  trackedValidCount: 0,
  excludedCount: 0,
  meanGap: 0.09,
  rangeLow: -0.2,
  rangeHigh: 0.38,
  gapDispersion: 1.02,
  verdictLevel: 'inconclusive',
  verdictDirection: null,
  profileConfidence: 'medium',
  distinctPlayerCount: 15,
} as const;

/** The stored row of a caveat of the media storm that entered with the values. */
const entered = (alertSheetId: number, kind: CaveatKind) => ({
  alertSheetId,
  kind,
  eventTypeId: MEDIA_STORM,
  playerEventId: null,
  knownContextReasons: null,
  computedAt: ENTERED_AT,
});

describe('the caveats that a section’s values bring', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let playerId: string;
  let sheet: AlertSheetRow;

  beforeEach(async () => {
    const restoreClock = installFakeClock(fixedClock(AT));
    const database = await createTestDatabase();
    db = database.db;
    await insertEventType(db);
    await insertEventType(db, { id: TRADE_REQUEST, name: 'Trade request' });
    ({ id: playerId } = await insertPlayer(db));
    sheet = await insertAlertSheet(db, { playerId });
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  /** The player profiled by a research result covering `eventTypeId` up to `endOn`. */
  async function profiled(endOn = '2026-11-08', eventTypeId = MEDIA_STORM) {
    const request = await insertRequest(db, { playerId });
    await insertImport(db, {
      request,
      covered: [{ eventTypeId, startOn: '2023-10-24', endOn }],
    });
  }

  /** The player's media storm profile with `values`. */
  async function profileWith(values: Partial<typeof sensitivityProfiles.$inferInsert>) {
    await insertProfile(db, { playerId });
    await db
      .update(sensitivityProfiles)
      .set(values)
      .where(eq(sensitivityProfiles.playerId, playerId));
  }

  /** The media storm trend with player B's values. */
  async function trendB() {
    const trend = await insertTrend(db);
    await db.update(generalTrends).set(TREND_B).where(eq(generalTrends.id, trend.id));
  }

  /** A case of the player that holds an event of an earlier sheet version (SEN-46). */
  async function earlierVersionCase() {
    const { id: caseId } = await insertAwaitingCase(db, { playerId });
    const overrides = { caseId, typeLinkMark: 'to_requalify' } as const;
    await insertDetectedEvent(db, { playerId, overrides });
  }

  /** The media storm section of the sheet, added at AT while a recalculation of the player that has ended since was waiting. */
  async function pendingSection() {
    await db.insert(recalculationJobs).values({ ...JOB, playerIds: [playerId] });
    const section = await db.transaction(async (tx) =>
      freezeSection(tx, {
        alertSheetId: sheet.id,
        kind: 'initial',
        eventTypeId: MEDIA_STORM,
        playerId,
        at: ADDED_AT,
      }),
    );
    await db.delete(recalculationJobs).where(eq(recalculationJobs.scope, JOB.scope));
    return section.id;
  }

  const didCompleteSheetCaveats = async (at = ENTERED_AT) =>
    db.transaction(async (tx) => didCompleteCaveats(tx, { sheet, eventTypeId: MEDIA_STORM, at }));

  /** The values of the section entering at `at`, then its caveats: whether each wrote. */
  async function complete(sectionId: number, at = ENTERED_AT) {
    const isEntered = await db.transaction(async (tx) =>
      didCompleteSection(tx, { sectionId, eventTypeId: MEDIA_STORM, playerId, at }),
    );
    return [isEntered, await didCompleteSheetCaveats(at)];
  }

  const caveatSet = async () => db.transaction(async (tx) => sheetCaveatSet(tx, sheet));

  /** Writes the sheet's caveats as its production at AT leaves them, the whole set. */
  async function produceCaveats() {
    const caveats = await caveatSet();
    await db.transaction(async (tx) =>
      writeCaveats(tx, { sheetId: sheet.id, caveats, at: ADDED_AT }, { kind: 'whole' }),
    );
  }

  const caveatRows = async () =>
    db
      .select()
      .from(alertSheetCaveats)
      .where(eq(alertSheetCaveats.alertSheetId, sheet.id))
      .orderBy(asc(alertSheetCaveats.id));

  async function kindsOf() {
    const rows = await caveatRows();
    return rows.map(({ kind, eventTypeId }) => [kind, eventTypeId]);
  }

  async function sectionRow(id: number): Promise<AlertSheetSectionRow | undefined> {
    const [row] = await db.select().from(alertSheetSections).where(eq(alertSheetSections.id, id));
    return row;
  }

  const snapshotsOf = async (sectionId: number) =>
    db
      .select({ kind: alertSheetSnapshots.kind, detail: alertSheetSnapshots.detail })
      .from(alertSheetSnapshots)
      .where(eq(alertSheetSnapshots.alertSheetSectionId, sectionId))
      .orderBy(asc(alertSheetSnapshots.kind));

  it('[ALE-05] [ALE-16] gives player B, 2 valid cases of the 5 needed beside a broad trend, the small sample at the instant the values enter, with no update entry', async () => {
    await profiled();
    const sectionId = await pendingSection();
    await produceCaveats();
    const produced = await caveatRows();
    await profileWith(PLAYER_B);
    await trendB();
    expect(await complete(sectionId)).toStrictEqual([true, true]);
    expect(await caveatRows()).toMatchObject([...produced, entered(sheet.id, 'small_sample')]);
    expect(await db.select().from(alertSheetUpdates)).toStrictEqual([]);
  });

  it.each([
    { name: 'the default of 5 brings nothing', ownerThresholds: [], kinds: [] },
    {
      name: '8, set after the section was added, brings the small sample',
      ownerThresholds: [8],
      kinds: [['small_sample', MEDIA_STORM]],
    },
  ])(
    '[CL-ALE-07] [ALE-05] reads the case threshold in force when the values enter, for 7 valid cases: $name',
    async ({ ownerThresholds, kinds }) => {
      await profiled();
      const sectionId = await pendingSection();
      await profileWith(DECIDED);
      for (const value of ownerThresholds) {
        await setOwnerParam(db, 'sensitivity.minValidCases', value);
      }
      expect(await complete(sectionId)).toStrictEqual([true, kinds.length > 0]);
      expect(await kindsOf()).toStrictEqual(kinds);
    },
  );

  it('[CL-ALE-07] adds after the tip-off the two kinds alone, the caveats frozen before keeping their rows though their inputs changed', async () => {
    await insertLeagueSeason(db, '2026-27');
    const { gameId, scheduledStartAt: tipOff } = await teamOneGameOn(db, '2026-11-10');
    await insertExpectedGame(db, { alertSheetId: sheet.id, gameId });
    const frozen = { caveatsFrozenAt: new Date(tipOff) };
    await db.update(alertSheets).set(frozen).where(eq(alertSheets.id, sheet.id));
    await profiled('2025-06-30');
    const sectionId = await pendingSection();
    const event = await insertDetectedEvent(db, {
      playerId,
      overrides: { injuryReturn: 'yes', injuryReturnOrigin: 'classification' },
    });
    await insertSheetEvent(db, { sectionId, playerEventId: event.id });
    const context = { kind: 'known_context', knownContextReasons: ['high_stakes'] } as const;
    await insertSheetCaveat(db, { alertSheetId: sheet.id, overrides: context });
    for (const kind of ['several_events', 'late_sheet'] as const) {
      await insertSheetCaveat(db, { alertSheetId: sheet.id, overrides: { kind } });
    }
    const before = await caveatRows();
    await profileWith(PLAYER_B);
    const later = new Date(tipOff + HOUR_MS);
    expect(await complete(sectionId, later)).toStrictEqual([true, true]);
    expect(await caveatRows()).toMatchObject([
      ...before,
      { ...entered(sheet.id, 'small_sample'), computedAt: later },
      { ...entered(sheet.id, 'incomplete_or_earlier_version'), computedAt: later },
    ]);
  });

  it('[CL-ALE-07] leaves another section of the sheet, frozen with 7 valid cases before the threshold went to 8, without a small sample', async () => {
    const overrides = { kind: 'later_event', eventTypeId: TRADE_REQUEST } as const;
    const other = await insertSheetSection(db, { alertSheetId: sheet.id, overrides });
    await insertSheetSnapshot(db, { owner: { sectionId: other.id } });
    await profiled();
    const sectionId = await pendingSection();
    await profileWith(DECIDED);
    await setOwnerParam(db, 'sensitivity.minValidCases', 8);
    expect(await complete(sectionId)).toStrictEqual([true, true]);
    expect(await kindsOf()).toStrictEqual([['small_sample', MEDIA_STORM]]);
  });

  it.each([
    {
      name: 'a coverage that leaves the profile incomplete',
      coveredUntil: '2025-06-30',
      earlierCases: 0,
      kinds: [['incomplete_or_earlier_version', MEDIA_STORM]],
    },
    {
      name: 'a case on an earlier type sheet version',
      coveredUntil: '2026-11-08',
      earlierCases: 1,
      kinds: [['incomplete_or_earlier_version', MEDIA_STORM]],
    },
    { name: 'a complete profile', coveredUntil: '2026-11-08', earlierCases: 0, kinds: [] },
  ])(
    '[ALE-05] [ALE-16] warns of an incomplete or earlier-version profile when the values enter: $name',
    async ({ coveredUntil, earlierCases, kinds }) => {
      await profiled(coveredUntil);
      const sectionId = await pendingSection();
      for (let added = 0; added < earlierCases; added += 1) {
        await earlierVersionCase();
      }
      await profileWith(DECIDED);
      expect(await complete(sectionId)).toStrictEqual([true, kinds.length > 0]);
      expect(await kindsOf()).toStrictEqual(kinds);
    },
  );

  it('[ALE-16] [CL-ALE-07] keeps the row of the direction caveat, whose form follows the verdict that entered', async () => {
    await profiled();
    const sectionId = await pendingSection();
    await produceCaveats();
    const produced = await caveatRows();
    const direction = { kind: 'effect_direction', eventTypeId: MEDIA_STORM };
    expect(await caveatSet()).toStrictEqual([{ ...direction, form: 'either_way' }]);
    await profileWith(DECIDED);
    expect(await complete(sectionId)).toStrictEqual([true, false]);
    expect(await caveatRows()).toStrictEqual(produced);
    expect(await caveatSet()).toStrictEqual([{ ...direction, form: 'opposite_effect_possible' }]);
  });

  it('[ALE-05] [CL-ALE-27] freezes a section whose recalculation ended with no profile with its notice and the trend alone, bringing neither caveat', async () => {
    await profiled();
    const sectionId = await pendingSection();
    await trendB();
    expect(await complete(sectionId)).toStrictEqual([true, false]);
    expect(await sectionRow(sectionId)).toMatchObject({
      profileState: 'frozen',
      frozenAt: ENTERED_AT,
      profileStatusNotice: 'no_measured_case_yet',
    });
    expect(await snapshotsOf(sectionId)).toMatchObject([{ kind: 'trend' }]);
    expect(await caveatRows()).toStrictEqual([]);
  });

  it('[ALE-05] [CL-ALE-27] freezes a profile that another recalculation covers saying it is in progress, with its caveats', async () => {
    await profiled();
    const sectionId = await pendingSection();
    await profileWith(PLAYER_B);
    await db.insert(recalculationJobs).values({ ...JOB, playerIds: [playerId] });
    expect(await complete(sectionId)).toStrictEqual([true, true]);
    expect(await sectionRow(sectionId)).toMatchObject({
      profileStatusNotice: 'recalculation_in_progress',
    });
    expect(await kindsOf()).toStrictEqual([['small_sample', MEDIA_STORM]]);
  });

  it('[ALE-05] keeps the section of a type not covered when added as not covered once the coverage gained it', async () => {
    await profiled('2026-11-08', TRADE_REQUEST);
    const sectionId = await pendingSection();
    expect(await sectionRow(sectionId)).toMatchObject({ typeNotCovered: true });
    await profiled();
    await profileWith(DECIDED);
    await trendB();
    expect(await complete(sectionId)).toStrictEqual([true, false]);
    expect(await sectionRow(sectionId)).toMatchObject({
      addedAt: ADDED_AT,
      typeNotCovered: true,
    });
    const [profile] = await snapshotsOf(sectionId);
    expect(profile?.detail).toMatchObject({ isIncomplete: false });
  });

  it('[CL-ALE-07] writes nothing and says so when the sheet already holds the caveats of the values', async () => {
    await profiled('2025-06-30');
    const sectionId = await pendingSection();
    await profileWith(PLAYER_B);
    expect(await complete(sectionId)).toStrictEqual([true, true]);
    const written = await caveatRows();
    expect(written.map(({ kind }) => kind)).toStrictEqual([
      'small_sample',
      'incomplete_or_earlier_version',
    ]);
    expect(await didCompleteSheetCaveats(new Date(AT + 2 * HOUR_MS))).toBe(false);
    expect(await caveatRows()).toStrictEqual(written);
  });
});
