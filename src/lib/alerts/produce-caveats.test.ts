import { and, eq, or } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { createTestDatabase, eventTypes, games } from '@/lib/db';
import {
  BIRTHDAY,
  DATABASE_TEST_TIMEOUT_MS,
  insertAlertSheet,
  insertCalendarCase,
  insertCalendarType,
  insertDetectedEvent,
  insertEventMark,
  insertEventType,
  insertExpectedGame,
  insertLeagueSeason,
  insertPlayer,
  insertSheetEvent,
  insertSheetSection,
  insertSheetSnapshot,
  MEDIA_STORM,
  readInStorageOrder,
  setOwnerParam,
  teamOneGameOn,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { sheetCaveatSet } from './produce-caveats';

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
const HIGH_STAKES: Caveat = { kind: 'known_context', knownContextReasons: ['high_stakes'] };
const EITHER_WAY: Caveat = {
  kind: 'effect_direction',
  eventTypeId: MEDIA_STORM,
  form: 'either_way',
};
/** The kinds of `caveats`, in their order. */
const kindsOf = (caveats: readonly Caveat[]) => caveats.map((caveat) => caveat.kind);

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
    expect(await caveatsOf(sheet)).toStrictEqual([SMALL_SAMPLE, EITHER_WAY, HIGH_STAKES]);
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

  it('[CL-ALE-13] [ALE-16] gives a calendar-derived event no confidence and no dating caveat, whatever its rows hold', async () => {
    const { gameId } = await teamOneGameOn(db, '2026-11-10');
    const { sheet } = await sheetWith({ snapshots: [MEDIUM_A] });
    const birthday = await insertCalendarCase(db, {
      playerId,
      derivedGameId: gameId,
      createdAt: AT,
    });
    const section = await insertSheetSection(db, {
      alertSheetId: sheet.id,
      overrides: { kind: 'later_event', eventTypeId: BIRTHDAY },
    });
    await insertSheetEvent(db, {
      sectionId: section.id,
      playerEventId: birthday.event.id,
      overrides: { detectionConfidenceAtIssue: NEAR_THRESHOLD },
    });
    await insertEventMark(db, { playerEventId: birthday.event.id });
    expect(await caveatsOf(sheet)).toStrictEqual([
      OPPOSITE,
      { ...EITHER_WAY, eventTypeId: BIRTHDAY },
      { kind: 'several_events' },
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

  it('[ALE-16] [H-ALE-06] [CL-ALE-07] compares the frozen values with the thresholds in force, not with their defaults', async () => {
    const profile = await sheetWith({ snapshots: [MEDIUM_A] });
    const uncovered = await sheetWith({
      snapshots: [MEDIUM_A, TREND_B],
      section: { typeNotCovered: true },
    });
    const byDefault = [
      kindsOf(await caveatsOf(profile.sheet)),
      kindsOf(await caveatsOf(uncovered.sheet)),
    ];
    // The profile has 7 valid cases and the trend 15 players.
    await setOwnerParam(db, 'sensitivity.minValidCases', 8);
    const moreCases = kindsOf(await caveatsOf(profile.sheet));
    await setOwnerParam(db, 'sensitivity.minValidCases', 5);
    await setOwnerParam(db, 'sensitivity.trendMinPlayers', 16);
    const morePlayers = kindsOf(await caveatsOf(uncovered.sheet));
    // The detection confidence is 86: below 77 plus the margin of 10, then below 70 plus 17.
    await setOwnerParam(db, 'detection.threshold', 77);
    const higherThreshold = kindsOf(await caveatsOf(profile.sheet));
    await setOwnerParam(db, 'detection.threshold', 70);
    await setOwnerParam(db, 'alerts.confidenceVigilanceMargin', 17);
    const widerMargin = kindsOf(await caveatsOf(profile.sheet));
    expect(byDefault).toStrictEqual([
      ['effect_direction'],
      ['effect_direction', 'type_not_covered'],
    ]);
    expect([moreCases, morePlayers, higherThreshold, widerMargin]).toStrictEqual([
      ['small_sample', 'effect_direction'],
      ['small_sample', 'effect_direction', 'type_not_covered'],
      ['effect_direction', 'confidence_near_threshold'],
      ['effect_direction', 'confidence_near_threshold'],
    ]);
  });

  it('[ALE-16] [SEN-14] [CL-ALE-19] gives a playoff game that eliminates nobody high stakes only while every playoff game counts as such, and only to the sheet that ends on it', async () => {
    const nov10 = await teamOneGameOn(db, '2026-11-10');
    const nov13 = await teamOneGameOn(db, '2026-11-13');
    await db.update(games).set({ phase: 'playoffs' }).where(eq(games.id, nov13.gameId));
    const { sheet } = await sheetWith({ gameId: nov13.gameId });
    const other = await sheetWith({ gameId: nov10.gameId });
    const byDefault = await caveatsOf(sheet);
    await setOwnerParam(db, 'sensitivity.allPlayoffGamesUnusualStakes', true);
    expect([byDefault, await caveatsOf(sheet), await caveatsOf(other.sheet)]).toStrictEqual([
      [SMALL_SAMPLE, EITHER_WAY],
      [SMALL_SAMPLE, EITHER_WAY, HIGH_STAKES],
      [SMALL_SAMPLE, EITHER_WAY],
    ]);
  });

  it('[ALE-16] [D-19] names the high stakes flagged on the event itself, whatever its expected game', async () => {
    const { sheet } = await sheetWith({
      event: { gameStakes: 'high', gameStakesOrigin: 'classification' },
    });
    expect(await caveatsOf(sheet)).toStrictEqual([SMALL_SAMPLE, EITHER_WAY, HIGH_STAKES]);
  });

  it('[ALE-16] [ALE-20] gives each section its own events and snapshots, in the order the sections and the events were added', async () => {
    const { sheet, sectionId, playerEventId } = await sheetWith({
      snapshots: [MEDIUM_A],
      confidence: NEAR_THRESHOLD,
      section: { addedAt: new Date(AT + 2) },
    });
    const earlier = await insertSheetSection(db, {
      alertSheetId: sheet.id,
      overrides: { kind: 'later_event', eventTypeId: TRADE_REQUEST, addedAt: new Date(AT + 1) },
    });
    const overrides = { detectionConfidenceAtIssue: NEAR_THRESHOLD, addedAt: new Date(AT - 1) };
    const { id: first } = await insertDetectedEvent(db, { playerId });
    await insertSheetEvent(db, { sectionId, playerEventId: first, overrides });
    const { id: ofTrade } = await insertDetectedEvent(db, {
      playerId,
      overrides: { eventTypeId: TRADE_REQUEST, sheetEventTypeId: TRADE_REQUEST },
    });
    await insertSheetEvent(db, { sectionId: earlier.id, playerEventId: ofTrade, overrides });
    expect(await readInStorageOrder(db, async (tx) => sheetCaveatSet(tx, sheet))).toStrictEqual([
      { ...EITHER_WAY, eventTypeId: TRADE_REQUEST },
      OPPOSITE,
      { kind: 'several_events' },
      ...[ofTrade, first, playerEventId].map((id) => ({
        kind: 'confidence_near_threshold',
        playerEventId: id,
      })),
    ]);
  });
});
