import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { alertSheetCaveats, createTestDatabase, games } from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertAlertSheet,
  insertDetectedEvent,
  insertEventMark,
  insertEventType,
  insertExpectedGame,
  insertLeagueSeason,
  insertPlayer,
  insertSheetCaveat,
  insertSheetEvent,
  insertSheetSection,
  insertSheetSnapshot,
  MEDIA_STORM,
  teamOneGameOn,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { sheetCaveatSet, writeCaveats } from './produce-caveats';

import type { CaveatScope } from './produce-caveats';
import type { AlertSheetRow } from './types';
import type { alertSheetSnapshots, Database, events } from '@/lib/db';
import type { Caveat } from '@/lib/stats-engine';

const AT = toEpochMs(Date.UTC(2026, 10, 8, 17, 0));
const TRADE_REQUEST = 'trade-request';
// Worked example 09, variant B: player B's media storm profile, +1.40 on 2 historical
// valid cases out of the 5 a verdict needs, inconclusive; the trend +0.09 on 48 valid
// cases of 15 players, inconclusive, of medium confidence. Its detection confidence is 86.
const PROFILE_B = {
  kind: 'profile',
  validCount: 2,
  historicalCount: 2,
  trackedCount: 0,
  excludedCount: 0,
  meanGap: 1.4,
  rangeLow: -0.01,
  rangeHigh: 2.81,
  verdictLevel: 'inconclusive',
  verdictDirection: null,
  profileConfidence: 'low',
} as const;
const TREND_B = {
  kind: 'trend',
  validCount: 48,
  playerCount: 15,
  historicalCount: null,
  trackedCount: null,
  excludedCount: null,
  fragile: null,
  validCaseThreshold: null,
  meanGap: 0.09,
  rangeLow: -0.2,
  rangeHigh: 0.38,
  verdictLevel: 'inconclusive',
  verdictDirection: null,
  profileConfidence: 'medium',
} as const;
// Sheet A: +0.83 on 7 valid cases, a possible increase of low confidence.
const PROFILE_A = {
  kind: 'profile',
  validCount: 7,
  historicalCount: 5,
  trackedCount: 2,
  excludedCount: 2,
  meanGap: 0.83,
  rangeLow: 0.07,
  rangeHigh: 1.59,
  verdictLevel: 'possible',
  verdictDirection: 'increase',
  profileConfidence: 'low',
} as const;
const B_CONFIDENCE = 86;
// Under the default threshold of 70 plus the vigilance margin of 10.
const NEAR_THRESHOLD = 75;
const SMALL_SAMPLE: Caveat = { kind: 'small_sample', eventTypeId: MEDIA_STORM };
const EITHER_WAY: Caveat = {
  kind: 'effect_direction',
  eventTypeId: MEDIA_STORM,
  form: 'either_way',
};

describe('the caveats of a sheet', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let playerId: string;

  beforeEach(async () => {
    const restoreClock = installFakeClock(fixedClock(AT));
    const database = await createTestDatabase();
    db = database.db;
    await insertEventType(db);
    await insertEventType(db, { id: TRADE_REQUEST, name: 'Trade request' });
    await insertLeagueSeason(db, '2026-27');
    ({ id: playerId } = await insertPlayer(db));
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  /**
   * A sheet of the player with a frozen initial section of the media storm holding one
   * detected event, its snapshots those given, its expected game the game given or
   * unknown, and `sheet` written over its row.
   */
  async function sheetWith({
    snapshots = [PROFILE_B, TREND_B],
    gameId = null,
    sheet = {},
    event = {},
    confidence = B_CONFIDENCE,
  }: Readonly<{
    snapshots?: readonly Partial<typeof alertSheetSnapshots.$inferInsert>[];
    gameId?: number | null;
    sheet?: Partial<AlertSheetRow>;
    event?: Partial<typeof events.$inferInsert>;
    confidence?: number | null;
  }> = {}) {
    const row = await insertAlertSheet(db, { playerId, overrides: sheet });
    const section = await insertSheetSection(db, { alertSheetId: row.id });
    for (const overrides of snapshots) {
      await insertSheetSnapshot(db, { owner: { sectionId: section.id }, overrides });
    }
    const { id: playerEventId } = await insertDetectedEvent(db, { playerId, overrides: event });
    await insertSheetEvent(db, {
      sectionId: section.id,
      playerEventId,
      overrides: { detectionConfidenceAtIssue: confidence },
    });
    await insertExpectedGame(db, { alertSheetId: row.id, gameId });
    return { sheet: row, sectionId: section.id, playerEventId };
  }

  const caveatsOf = async (sheet: AlertSheetRow) =>
    db.transaction(async (tx) => sheetCaveatSet(tx, sheet));

  /** The caveats of the sheet as stored, in the order they were written. */
  async function storedOf(sheetId: number) {
    const rows = await db
      .select()
      .from(alertSheetCaveats)
      .where(eq(alertSheetCaveats.alertSheetId, sheetId))
      .orderBy(asc(alertSheetCaveats.id));
    return rows.map(({ kind, eventTypeId, playerEventId, knownContextReasons, computedAt }) => ({
      kind,
      eventTypeId,
      playerEventId,
      knownContextReasons,
      computedAt: computedAt.getTime(),
    }));
  }

  const write = async (sheetId: number, caveats: readonly Caveat[], scope: CaveatScope) =>
    db.transaction(async (tx) =>
      writeCaveats(tx, { sheetId, caveats, at: new Date(AT + 1) }, scope),
    );

  it('[ALE-16] [CL-ALE-03] gives worked example B only the small sample and the direction either way', async () => {
    const { sheet } = await sheetWith();
    expect(await caveatsOf(sheet)).toStrictEqual([SMALL_SAMPLE, EITHER_WAY]);
  });

  it('[ALE-16] gives sheet A the small sample of a low-confidence profile and the opposite effect possible', async () => {
    const { sheet } = await sheetWith({ snapshots: [PROFILE_A] });
    expect(await caveatsOf(sheet)).toStrictEqual([
      SMALL_SAMPLE,
      { kind: 'effect_direction', eventTypeId: MEDIA_STORM, form: 'opposite_effect_possible' },
    ]);
  });

  it('[ALE-16] [SEN-46] reads an incomplete profile and earlier-version cases from the frozen detail', async () => {
    const detail = { isIncomplete: true, earlierVersionCaseCount: 0 };
    const { sheet } = await sheetWith({
      snapshots: [{ ...PROFILE_A, profileConfidence: 'medium', detail }],
    });
    const earlier = await sheetWith({
      snapshots: [
        { ...PROFILE_A, profileConfidence: 'medium', detail: { earlierVersionCaseCount: 2 } },
      ],
    });
    const incomplete: Caveat = { kind: 'incomplete_or_earlier_version', eventTypeId: MEDIA_STORM };
    const opposite: Caveat = {
      kind: 'effect_direction',
      eventTypeId: MEDIA_STORM,
      form: 'opposite_effect_possible',
    };
    expect([await caveatsOf(sheet), await caveatsOf(earlier.sheet)]).toStrictEqual([
      [opposite, incomplete],
      [opposite, incomplete],
    ]);
  });

  it('[ALE-16] [CL-ALE-09] gives a pending section, without values yet, the direction either way alone', async () => {
    const { sheet } = await sheetWith({ snapshots: [] });
    expect(await caveatsOf(sheet)).toStrictEqual([EITHER_WAY]);
  });

  it('[CA-ALE-08] [ALE-15] [ALE-16] gives a playoff elimination expected game the known context of high stakes', async () => {
    const { gameId } = await teamOneGameOn(db, '2026-11-13');
    await db
      .update(games)
      .set({ phase: 'playoffs', isEliminationGame: true })
      .where(eq(games.id, gameId));
    const { sheet } = await sheetWith({ gameId });
    expect(await caveatsOf(sheet)).toStrictEqual([
      SMALL_SAMPLE,
      EITHER_WAY,
      { kind: 'known_context', knownContextReasons: ['high_stakes'] },
    ]);
  });

  it('[ALE-16] [H-ALE-06] [DET-32] marks a confidence near the threshold, a dating to verify and the known context of its event, never a lifted mark', async () => {
    const { sheet, playerEventId } = await sheetWith({
      snapshots: [PROFILE_A],
      confidence: NEAR_THRESHOLD,
      event: { injuryReturn: 'yes', injuryReturnOrigin: 'classification' },
    });
    await insertEventMark(db, { playerEventId });
    const other = await sheetWith({ snapshots: [PROFILE_A] });
    await insertEventMark(db, {
      playerEventId: other.playerEventId,
      overrides: { status: 'lifted', resolvedAt: new Date(AT) },
    });
    const [caveats, lifted] = [await caveatsOf(sheet), await caveatsOf(other.sheet)];
    expect(caveats.slice(2)).toStrictEqual([
      { kind: 'known_context', knownContextReasons: ['injury_return_flagged'] },
      { kind: 'confidence_near_threshold', playerEventId },
      { kind: 'dating_to_verify', playerEventId },
    ]);
    expect(lifted.map((caveat) => caveat.kind)).toStrictEqual(['small_sample', 'effect_direction']);
  });

  it('[ALE-16] [ALE-24] gives a late sheet its caveat', async () => {
    const { sheet } = await sheetWith({ sheet: { isLate: true } });
    expect(await caveatsOf(sheet)).toStrictEqual([
      SMALL_SAMPLE,
      EITHER_WAY,
      { kind: 'late_sheet' },
    ]);
  });

  it('[ALE-16] [H-ALE-02] marks several events when a related sheet of the player ends on the same game', async () => {
    const { gameId } = await teamOneGameOn(db, '2026-11-10');
    const { sheet } = await sheetWith({ gameId });
    const alone = await caveatsOf(sheet);
    await sheetWith({ gameId });
    const together = await caveatsOf(sheet);
    expect([alone, together].map((caveats) => caveats.map((caveat) => caveat.kind))).toStrictEqual([
      ['small_sample', 'effect_direction'],
      ['small_sample', 'effect_direction', 'several_events'],
    ]);
  });

  it('[ALE-16] [CL-ALE-07] replaces the whole set before the freeze: the rows that no longer apply go, the new ones come, the others stay', async () => {
    const { sheet } = await sheetWith();
    await insertSheetCaveat(db, {
      alertSheetId: sheet.id,
      overrides: { eventTypeId: MEDIA_STORM },
    });
    await insertSheetCaveat(db, { alertSheetId: sheet.id, overrides: { kind: 'late_sheet' } });
    const highStakes: Caveat = { kind: 'known_context', knownContextReasons: ['high_stakes'] };
    const caveats = [SMALL_SAMPLE, EITHER_WAY, highStakes];
    expect(await write(sheet.id, caveats, { kind: 'whole' })).toBe(3);
    expect(await storedOf(sheet.id)).toStrictEqual([
      {
        kind: 'small_sample',
        eventTypeId: MEDIA_STORM,
        playerEventId: null,
        knownContextReasons: null,
        computedAt: AT,
      },
      {
        kind: 'effect_direction',
        eventTypeId: MEDIA_STORM,
        playerEventId: null,
        knownContextReasons: null,
        computedAt: AT + 1,
      },
      {
        kind: 'known_context',
        eventTypeId: null,
        playerEventId: null,
        knownContextReasons: ['high_stakes'],
        computedAt: AT + 1,
      },
    ]);
    expect(await write(sheet.id, caveats, { kind: 'whole' })).toBe(0);
  });

  it('[ALE-19] [ALE-20] [CL-ALE-07] adds after the freeze only what a section added then brings, the frozen caveats unchanged', async () => {
    const { sheet, playerEventId } = await sheetWith();
    await insertSheetCaveat(db, { alertSheetId: sheet.id, overrides: { kind: 'late_sheet' } });
    const scope: CaveatScope = { kind: 'added', eventTypeId: TRADE_REQUEST, playerEventId };
    const caveats: readonly Caveat[] = [
      SMALL_SAMPLE,
      { kind: 'effect_direction', eventTypeId: TRADE_REQUEST, form: 'either_way' },
      { kind: 'known_context', knownContextReasons: ['high_stakes'] },
      { kind: 'several_events' },
      { kind: 'dating_to_verify', playerEventId },
    ];
    expect(await write(sheet.id, caveats, scope)).toBe(3);
    const stored = await storedOf(sheet.id);
    expect(stored.map(({ kind, eventTypeId }) => [kind, eventTypeId])).toStrictEqual([
      ['late_sheet', null],
      ['effect_direction', TRADE_REQUEST],
      ['several_events', null],
      ['dating_to_verify', null],
    ]);
    expect(await write(sheet.id, caveats, scope)).toBe(0);
  });
});
