import { and, asc, eq, or } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { alertSheetCaveats, createTestDatabase, eventTypes, games } from '@/lib/db';
import {
  BIRTHDAY,
  DATABASE_TEST_TIMEOUT_MS,
  insertAlertSheet,
  insertCalendarType,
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
  setOwnerParam,
  teamOneGameOn,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { sheetCaveatSet, writeCaveats } from './produce-caveats';

import type { CaveatScope } from './produce-caveats';
import type { AlertSheetRow } from './types';
import type {
  alertSheetExpectedGames,
  alertSheetSections,
  alertSheetSnapshots,
  Database,
  events,
} from '@/lib/db';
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
// Sheet A's profile of medium confidence, which gives no small sample of its own.
const MEDIUM_A = { ...PROFILE_A, profileConfidence: 'medium' } as const;
const OPPOSITE: Caveat = {
  kind: 'effect_direction',
  eventTypeId: MEDIA_STORM,
  form: 'opposite_effect_possible',
};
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
    section: sectionOverrides = {},
    event = {},
    confidence = B_CONFIDENCE,
    entry = {},
  }: Readonly<{
    snapshots?: readonly Partial<typeof alertSheetSnapshots.$inferInsert>[];
    gameId?: number | null;
    sheet?: Partial<AlertSheetRow>;
    section?: Partial<typeof alertSheetSections.$inferInsert>;
    event?: Partial<typeof events.$inferInsert>;
    confidence?: number | null;
    entry?: Partial<typeof alertSheetExpectedGames.$inferInsert>;
  }> = {}) {
    const row = await insertAlertSheet(db, { playerId, overrides: sheet });
    const section = await insertSheetSection(db, {
      alertSheetId: row.id,
      overrides: sectionOverrides,
    });
    for (const overrides of snapshots) {
      await insertSheetSnapshot(db, { owner: { sectionId: section.id }, overrides });
    }
    const { id: playerEventId } = await insertDetectedEvent(db, { playerId, overrides: event });
    await insertSheetEvent(db, {
      sectionId: section.id,
      playerEventId,
      overrides: { detectionConfidenceAtIssue: confidence },
    });
    await insertExpectedGame(db, { alertSheetId: row.id, gameId, overrides: entry });
    return { sheet: row, sectionId: section.id, playerEventId };
  }

  /**
   * Leaves the opponent criterion of 2026-27 one team to judge, the visitors of `gameId`:
   * every final game of the home team no longer counts, the visitors win each of theirs,
   * and one game is enough to judge a team.
   */
  async function strongVisitorsOf(gameId: number) {
    const [game] = await db.select().from(games).where(eq(games.id, gameId));
    const [home, away] = [game?.homeTeamId ?? 0, game?.awayTeamId ?? 0];
    const final = and(eq(games.season, '2026-27'), eq(games.status, 'final'));
    const ofHome = or(eq(games.homeTeamId, home), eq(games.awayTeamId, home));
    await db.update(games).set({ status: 'scheduled' }).where(and(final, ofHome));
    const won = {
      home: { homeScore: 110, awayScore: 90 },
      away: { homeScore: 90, awayScore: 110 },
    };
    await db
      .update(games)
      .set(won.home)
      .where(and(final, eq(games.homeTeamId, away)));
    await db
      .update(games)
      .set(won.away)
      .where(and(final, eq(games.awayTeamId, away)));
    await setOwnerParam(db, 'sensitivity.opponentMinGames', 1);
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
    const nov13 = await teamOneGameOn(db, '2026-11-13');
    const { sheet } = await sheetWith({ gameId });
    const alone = await caveatsOf(sheet);
    await sheetWith({ gameId });
    const together = await caveatsOf(sheet);
    const other = await sheetWith({ gameId: nov13.gameId });
    const ofOtherGame = await caveatsOf(other.sheet);
    expect(
      [alone, together, ofOtherGame].map((caveats) => caveats.map((caveat) => caveat.kind)),
    ).toStrictEqual([
      ['small_sample', 'effect_direction'],
      ['small_sample', 'effect_direction', 'several_events'],
      ['small_sample', 'effect_direction'],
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

  it('[ALE-16] [ALE-14] [CL-ALE-13] marks a type not covered unless it is calendar-derived, and a criterion switched off for the type', async () => {
    await insertCalendarType(db);
    const uncovered = await sheetWith({
      snapshots: [MEDIUM_A, TREND_B],
      section: { typeNotCovered: true },
    });
    const birthday = await sheetWith({
      snapshots: [MEDIUM_A],
      section: { eventTypeId: BIRTHDAY, typeNotCovered: true },
    });
    const [ofUncovered, ofBirthday] = [
      await caveatsOf(uncovered.sheet),
      await caveatsOf(birthday.sheet),
    ];
    await db
      .update(eventTypes)
      .set({ switchedOffCriterion: 'unusual_stakes' })
      .where(eq(eventTypes.id, MEDIA_STORM));
    const switched = await sheetWith({ snapshots: [MEDIUM_A] });
    expect([ofUncovered, ofBirthday, await caveatsOf(switched.sheet)]).toStrictEqual([
      [OPPOSITE, { kind: 'type_not_covered', eventTypeId: MEDIA_STORM }],
      [{ ...OPPOSITE, eventTypeId: BIRTHDAY }],
      [OPPOSITE, { kind: 'confounder_not_separable', eventTypeId: MEDIA_STORM }],
    ]);
  });

  it('[ALE-16] [ALE-14] reads a small sample from the frozen counts: the profile’s valid cases, and for a type not covered the trend’s cases, players and confidence', async () => {
    const few = await sheetWith({
      snapshots: [{ ...MEDIUM_A, validCount: 3, historicalCount: 1, trackedCount: 2 }],
    });
    const trends = [
      TREND_B,
      { ...TREND_B, validCount: 3 },
      { ...TREND_B, playerCount: 2 },
      { ...TREND_B, profileConfidence: 'low' },
    ] as const;
    const uncovered = [];
    for (const trend of trends) {
      const { sheet } = await sheetWith({
        snapshots: [MEDIUM_A, trend],
        section: { typeNotCovered: true },
      });
      uncovered.push(await caveatsOf(sheet));
    }
    const notCovered: Caveat = { kind: 'type_not_covered', eventTypeId: MEDIA_STORM };
    expect([await caveatsOf(few.sheet), ...uncovered]).toStrictEqual([
      [SMALL_SAMPLE, OPPOSITE],
      [OPPOSITE, notCovered],
      [SMALL_SAMPLE, OPPOSITE, notCovered],
      [SMALL_SAMPLE, OPPOSITE, notCovered],
      [SMALL_SAMPLE, OPPOSITE, notCovered],
    ]);
  });

  it('[ALE-16] [CL-ALE-14] leaves a dismissed event of the sheet out of its caveats, and reads only a set dating mark as one to verify', async () => {
    const { sheet, sectionId, playerEventId } = await sheetWith();
    const { id: dismissed } = await insertDetectedEvent(db, {
      playerId,
      overrides: {
        detectedStatus: 'dismissed',
        dismissalReason: 'not_an_event',
        dismissedAt: new Date(AT),
        injuryReturn: 'yes',
        injuryReturnOrigin: 'classification',
      },
    });
    await insertSheetEvent(db, {
      sectionId,
      playerEventId: dismissed,
      overrides: { detectionConfidenceAtIssue: NEAR_THRESHOLD },
    });
    await insertEventMark(db, { playerEventId: dismissed });
    await insertEventMark(db, { playerEventId, overrides: { mark: 'description_to_review' } });
    expect(await caveatsOf(sheet)).toStrictEqual([SMALL_SAMPLE, EITHER_WAY]);
  });

  it('[ALE-16] [SEN-15] [CL-ALE-19] judges the opponent of the side his team plays on, with the win shares in force', async () => {
    const { gameId } = await teamOneGameOn(db, '2026-11-13');
    await strongVisitorsOf(gameId);
    const atHome = await sheetWith({ gameId });
    const away = await sheetWith({ gameId, entry: { isHome: false } });
    const [ofHome, ofAway] = [await caveatsOf(atHome.sheet), await caveatsOf(away.sheet)];
    await setOwnerParam(db, 'sensitivity.opponentWinShareHigh', 100);
    const strength: Caveat = { kind: 'known_context', knownContextReasons: ['opponent_strength'] };
    const several: Caveat = { kind: 'several_events' };
    expect([ofHome, ofAway, await caveatsOf(atHome.sheet)]).toStrictEqual([
      [SMALL_SAMPLE, EITHER_WAY, strength, several],
      [SMALL_SAMPLE, EITHER_WAY, several],
      [SMALL_SAMPLE, EITHER_WAY, several],
    ]);
  });

  it('[ALE-16] [ALE-23] [CL-ALE-07] reads the known context from the sheet’s current game, never from a game it moved away from', async () => {
    const nov10 = await teamOneGameOn(db, '2026-11-10');
    const nov13 = await teamOneGameOn(db, '2026-11-13');
    await db
      .update(games)
      .set({ phase: 'playoffs', isEliminationGame: true })
      .where(eq(games.id, nov10.gameId));
    const { sheet } = await sheetWith({
      gameId: nov10.gameId,
      entry: { state: 'superseded', supersededAt: new Date(AT), supersessionReason: 'postponed' },
    });
    await insertExpectedGame(db, { alertSheetId: sheet.id, gameId: nov13.gameId });
    expect(await caveatsOf(sheet)).toStrictEqual([SMALL_SAMPLE, EITHER_WAY]);
  });

  it('[ALE-16] [CL-ALE-07] replaces a known context whose reasons changed', async () => {
    const { sheet } = await sheetWith();
    await insertSheetCaveat(db, {
      alertSheetId: sheet.id,
      overrides: { kind: 'known_context', knownContextReasons: ['high_stakes'] },
    });
    const injury: Caveat = {
      kind: 'known_context',
      knownContextReasons: ['injury_return_flagged'],
    };
    expect(await write(sheet.id, [injury], { kind: 'whole' })).toBe(2);
    const stored = await storedOf(sheet.id);
    expect(stored.map((row) => row.knownContextReasons)).toStrictEqual([['injury_return_flagged']]);
  });
});
