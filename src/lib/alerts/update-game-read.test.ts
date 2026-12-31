import { asc, eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  alertSheetEvents,
  alertSheetExpectedGames,
  alertSheets,
  alertSheetSections,
  alertSheetUpdates,
  cases,
  createTestDatabase,
  events,
  followedPlayers,
  games,
  incidents,
  playerTeamChanges,
  teamSourceRefs,
  trackedCases,
} from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertAlertSheet,
  insertAwaitingCase,
  insertBoxScores,
  insertCalendarCase,
  insertDetectedEvent,
  insertEventType,
  insertExpectedGame,
  insertHistoricalEvent,
  insertImport,
  insertLeagueSeason,
  insertPlayer,
  insertRequest,
  insertSheetEvent,
  insertSheetSection,
  leaguePlayerId,
  readInStorageOrder,
  teamOneGameOn,
} from '@/lib/testing';
import { fixedClock, gameDayStart, installFakeClock, toEpochMs, toIsoDate } from '@/lib/time';

import { expectedGameFromEvents } from './update-game-read';

import type { SheetExpectedGame } from './update-game-read';
import type { Database } from '@/lib/db';
import type { EpochMs } from '@/lib/time';

// Sunday 8 November 2026, noon in New York: 2026-27 is played up to the 7th, and team 1
// plays next on the 10th, the 13th and the 16th.
const NOW = toEpochMs(Date.UTC(2026, 10, 8, 17, 0));
const MINUTE_MS = 60_000;
// Monday 15 January 2029, a day that no stored season covers, after every stored game.
const AFTER_EVERY_GAME = toEpochMs(Date.UTC(2029, 0, 15, 17, 0));
const P01 = leaguePlayerId('p01');
// The measurement of a case that has its game, final (CL-SEN-05).
const MEASUREMENT = {
  statusReason: null,
  performanceIndex: 14,
  baselineSeason: '2026-27',
  baselinePhase: 'regular_season',
  baselineGameCount: 9,
  baselineMean: 12.4,
  baselineStandardDeviation: 3.1,
  baselineStatus: 'final',
  baselineIsPartial: false,
  normalizedGap: 0.5,
  gapStatus: 'final',
} as const;
// The columns of an event the owner dismissed, whatever its case.
const DISMISSED = {
  detectedStatus: 'dismissed',
  dismissalReason: 'not_an_event',
  dismissedAt: new Date(NOW),
} as const;

/** The answer's event, game, team and passed game; or its event and unknown reason. */
const summary = (found: SheetExpectedGame | null) => {
  if (found === null) {
    return null;
  }
  const { eventId, expected } = found;
  return expected.state === 'current'
    ? [eventId, expected.live.game.id, expected.live.teamId, expected.passedGameId]
    : [eventId, expected.unknownReason];
};

describe('the game an alert sheet expects', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let team1: number;
  let nov7: Awaited<ReturnType<typeof teamOneGameOn>>;
  let nov10: Awaited<ReturnType<typeof teamOneGameOn>>;
  let nov13: Awaited<ReturnType<typeof teamOneGameOn>>;

  beforeEach(async () => {
    const restoreClock = installFakeClock(fixedClock(NOW));
    const database = await createTestDatabase();
    db = database.db;
    await insertEventType(db);
    await insertLeagueSeason(db, '2026-27');
    const [team] = await db
      .select({ id: teamSourceRefs.teamId })
      .from(teamSourceRefs)
      .where(eq(teamSourceRefs.sourceTeamRef, '1'));
    team1 = team?.id ?? 0;
    await insertPlayer(db, { overrides: { currentTeamId: team1 } });
    await insertBoxScores(db, { playerId: P01, source: 'p01', season: '2026-27' });
    nov7 = await teamOneGameOn(db, '2026-11-07');
    nov10 = await teamOneGameOn(db, '2026-11-10');
    nov13 = await teamOneGameOn(db, '2026-11-13');
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  /** A detected event of the player, its reference instant given, on a case of its own awaiting its game. */
  async function detected(referenceAt: EpochMs = NOW): Promise<number> {
    const { id: caseId } = await insertAwaitingCase(db, { playerId: P01 });
    const event = await insertDetectedEvent(db, {
      playerId: P01,
      overrides: { caseId, referenceAt: new Date(referenceAt) },
    });
    return event.id;
  }

  /** A calendar-derived event of the player, its derived game given, on a case awaiting its game. */
  async function derived(derivedGameId: number): Promise<number> {
    const { event } = await insertCalendarCase(db, {
      playerId: P01,
      derivedGameId,
      createdAt: NOW,
    });
    return event.id;
  }

  /** Writes `values` over the case of the event. */
  async function caseOf(eventId: number, values: Partial<typeof cases.$inferInsert>) {
    const [event] = await db.select().from(events).where(eq(events.id, eventId));
    await db
      .update(cases)
      .set(values)
      .where(eq(cases.id, event?.caseId ?? 0));
  }

  /** An open sheet of the player whose initial section holds the events, placed in the order given. */
  async function sheetOf(eventIds: readonly number[], overrides = {}): Promise<number> {
    const sheet = await insertAlertSheet(db, { playerId: P01, overrides });
    const section = await insertSheetSection(db, { alertSheetId: sheet.id });
    for (const playerEventId of eventIds) {
      await insertSheetEvent(db, { sectionId: section.id, playerEventId });
    }
    return sheet.id;
  }

  /** The read in a transaction that refuses any write and any row lock. */
  const read = async (sheetId: number) =>
    db.transaction(async (tx) => {
      await tx.execute(sql`SET TRANSACTION READ ONLY`);
      return expectedGameFromEvents(tx, sheetId);
    });
  const answerOf = async (sheetId: number) => summary(await read(sheetId));

  /** Makes the game final, with the lines of both teams published or not, none of them the player's. */
  async function finalWithout(gameId: number, areLinesPublished: boolean) {
    await db
      .update(games)
      .set({
        status: 'final',
        homeScore: 101,
        awayScore: 99,
        homeLinesPublished: areLinesPublished,
        awayLinesPublished: areLinesPublished,
      })
      .where(eq(games.id, gameId));
  }

  /** Makes the game `gameId` give way: postponed, canceled, or final without the player. */
  async function gaveWay(gameId: number, how: 'postponed' | 'canceled' | 'not_played') {
    if (how === 'not_played') {
      await finalWithout(gameId, true);
      return;
    }
    await db.update(games).set({ status: how }).where(eq(games.id, gameId));
  }

  it('[ALE-23] gives a sheet of one detected event its game, his team and the game its instant follows, none or named', async () => {
    const before = await detected(NOW);
    const afterTipOff = await detected(toEpochMs(nov7.scheduledStartAt + MINUTE_MS));
    expect([
      await answerOf(await sheetOf([before])),
      await answerOf(await sheetOf([afterTipOff])),
    ]).toStrictEqual([
      [before, nov10.gameId, team1, null],
      [afterTipOff, nov10.gameId, team1, nov7.gameId],
    ]);
  });

  it('[ALE-23] gives the earliest of the games that two events await, whichever was placed first', async () => {
    const onNov13 = toEpochMs(nov10.scheduledStartAt + MINUTE_MS);
    const [early, late] = [await detected(NOW), await detected(onNov13)];
    const [lateFirst, earlySecond] = [await detected(onNov13), await detected(NOW)];
    expect([
      await answerOf(await sheetOf([early, late])),
      await answerOf(await sheetOf([lateFirst, earlySecond])),
    ]).toStrictEqual([
      [early, nov10.gameId, team1, null],
      [earlySecond, nov10.gameId, team1, null],
    ]);
  });

  it.each([
    ['measured', { ...MEASUREMENT, status: 'measured' }],
    ['excluded', { ...MEASUREMENT, status: 'excluded' }],
    ['not measurable', { status: 'not_measurable', statusReason: 'no_game_within_window' }],
  ] as const)(
    '[ALE-23] leaves out an event whose case is %s, and gives no answer for a sheet with no other',
    async (_status, values) => {
      const left = await detected(NOW);
      const later = await detected(toEpochMs(nov10.scheduledStartAt + MINUTE_MS));
      const measuredGameId = values.status === 'not_measurable' ? null : nov7.gameId;
      await caseOf(left, { ...values, measuredGameId });
      const sheetId = await sheetOf([left, later]);
      const besideAnother = await answerOf(sheetId);
      await db.update(events).set(DISMISSED).where(eq(events.id, later));
      expect([besideAnother, await answerOf(sheetId)]).toStrictEqual([
        [later, nov13.gameId, team1, nov10.gameId],
        null,
      ]);
    },
  );

  it('[ALE-23] leaves out a dismissed event, even while its case still awaits its game', async () => {
    const dismissed = await detected(NOW);
    const later = await detected(toEpochMs(nov10.scheduledStartAt + MINUTE_MS));
    await db.update(events).set(DISMISSED).where(eq(events.id, dismissed));
    expect(await answerOf(await sheetOf([dismissed, later]))).toStrictEqual([
      later,
      nov13.gameId,
      team1,
      nov10.gameId,
    ]);
  });

  it('counts an event without a case as awaiting its game', async () => {
    const event = await insertDetectedEvent(db, { playerId: P01 });
    expect(await answerOf(await sheetOf([event.id]))).toStrictEqual([
      event.id,
      nov10.gameId,
      team1,
      null,
    ]);
  });

  it('gives no answer for a sheet with no event, nor for one that does not exist', async () => {
    const sheetId = await sheetOf([]);
    expect([await read(sheetId), await read(sheetId + 1)]).toStrictEqual([null, null]);
  });

  it('reads a sheet whatever its status', async () => {
    const event = await detected(NOW);
    const sheetId = await sheetOf([event], { status: 'closed' });
    expect(await answerOf(sheetId)).toStrictEqual([event, nov10.gameId, team1, null]);
  });

  it.each(['postponed', 'canceled', 'not_played'] as const)(
    '[ALE-23] passes over a game that is %s and gives the next one',
    async (how) => {
      const event = await detected(NOW);
      const sheetId = await sheetOf([event]);
      await gaveWay(nov10.gameId, how);
      expect(await answerOf(sheetId)).toStrictEqual([event, nov13.gameId, team1, null]);
    },
  );

  it('[ALE-23] keeps a final game whose lines are not published yet', async () => {
    const event = await detected(NOW);
    const sheetId = await sheetOf([event]);
    await finalWithout(nov10.gameId, false);
    expect(await answerOf(sheetId)).toStrictEqual([event, nov10.gameId, team1, null]);
  });

  /** Leaves the player without a team from a minute before now, so that no game of theirs is known. */
  async function withoutTeam() {
    await db
      .update(followedPlayers)
      .set({ currentTeamId: null })
      .where(eq(followedPlayers.id, P01));
    await db.insert(playerTeamChanges).values({
      playerId: P01,
      changedAt: new Date(NOW - MINUTE_MS),
      previousTeamId: team1,
      newTeamId: null,
      origin: 'entered',
    });
  }

  it('[ALE-23] gives the reason that no game is known, from the event placed first', async () => {
    const [first, second] = [await detected(NOW), await detected(NOW)];
    const sheetId = await sheetOf([second, first]);
    await withoutTeam();
    expect(await answerOf(sheetId)).toStrictEqual([second, 'player_without_team']);
  });

  it('[ALE-23] gives a known game over an unknown one, whichever was placed first', async () => {
    await db.insert(incidents).values({ kind: 'stats_source_unavailable' });
    const [unknownFirst, known] = [await detected(AFTER_EVERY_GAME), await detected(NOW)];
    const [knownFirst, unknown] = [await detected(NOW), await detected(AFTER_EVERY_GAME)];
    const unknownAlone = await detected(AFTER_EVERY_GAME);
    expect([
      await answerOf(await sheetOf([unknownFirst, known])),
      await answerOf(await sheetOf([knownFirst, unknown])),
      await answerOf(await sheetOf([unknownAlone])),
    ]).toStrictEqual([
      [known, nov10.gameId, team1, null],
      [knownFirst, nov10.gameId, team1, null],
      [unknownAlone, 'stats_source_unavailable'],
    ]);
  });

  it('[CL-ALE-13] [CL-SUI-14] gives a calendar-derived event its derived game, never an earlier one', async () => {
    const event = await derived(nov13.gameId);
    expect(await answerOf(await sheetOf([event]))).toStrictEqual([
      event,
      nov13.gameId,
      team1,
      null,
    ]);
  });

  it('[CL-ALE-13] reads a derived game that starts at the very start of its US day', async () => {
    const event = await derived(nov13.gameId);
    const dayStart = gameDayStart(toIsoDate('2026-11-13'));
    await db
      .update(games)
      .set({ scheduledStartAt: new Date(dayStart), isStartTimeTbd: true })
      .where(eq(games.id, nov13.gameId));
    expect(await answerOf(await sheetOf([event]))).toStrictEqual([
      event,
      nov13.gameId,
      team1,
      null,
    ]);
  });

  it('[CL-ALE-13] keeps a derived game that now stands on a later US day, after the next one', async () => {
    const event = await derived(nov13.gameId);
    const nov17 = gameDayStart(toIsoDate('2026-11-17'));
    await db
      .update(games)
      .set({ gameDayOn: '2026-11-17', scheduledStartAt: new Date(nov17 + MINUTE_MS) })
      .where(eq(games.id, nov13.gameId));
    expect(await answerOf(await sheetOf([event]))).toStrictEqual([
      event,
      nov13.gameId,
      team1,
      null,
    ]);
  });

  it.each(['postponed', 'canceled', 'not_played'] as const)(
    '[CL-ALE-13] gives no answer for a calendar-derived event whose derived game is %s',
    async (how) => {
      const event = await derived(nov13.gameId);
      const sheetId = await sheetOf([event]);
      await gaveWay(nov13.gameId, how);
      await expect(read(sheetId)).resolves.toBeNull();
    },
  );

  it('[CL-ALE-13] lets the detected event decide alone beside a calendar-derived one without a candidate', async () => {
    const calendarEvent = await derived(nov10.gameId);
    const event = await detected(NOW);
    const sheetId = await sheetOf([calendarEvent, event]);
    await gaveWay(nov10.gameId, 'postponed');
    expect(await answerOf(sheetId)).toStrictEqual([event, nov13.gameId, team1, null]);
  });

  it('[ALE-23] gives the derived game of a calendar-derived event when it is the earliest', async () => {
    const event = await detected(toEpochMs(nov10.scheduledStartAt + MINUTE_MS));
    const calendarEvent = await derived(nov10.gameId);
    expect(await answerOf(await sheetOf([event, calendarEvent]))).toStrictEqual([
      calendarEvent,
      nov10.gameId,
      team1,
      null,
    ]);
  });

  it('[ALE-23] [CL-ALE-02] answers for two events of one game with the one placed first, whose instant gives the passed game', async () => {
    const afterTipOff = toEpochMs(nov7.scheduledStartAt + MINUTE_MS);
    const [named, unnamed] = [await detected(afterTipOff), await detected(NOW)];
    const [unnamedFirst, namedSecond] = [await detected(NOW), await detected(afterTipOff)];
    const sheetId = await sheetOf([unnamed, named]);
    const other = await sheetOf([namedSecond, unnamedFirst]);
    // Rewrites the row placed first, which the table then stores after the other.
    await db
      .update(alertSheetEvents)
      .set({ addedAt: new Date(NOW + MINUTE_MS) })
      .where(eq(alertSheetEvents.playerEventId, unnamed));
    const stored = await readInStorageOrder(db, async (tx) => expectedGameFromEvents(tx, sheetId));
    expect([summary(stored), await answerOf(other)]).toStrictEqual([
      [unnamed, nov10.gameId, team1, null],
      [namedSecond, nov10.gameId, team1, nov7.gameId],
    ]);
  });

  it('gives no candidate for an event that holds neither a reference instant nor a derived game', async () => {
    const request = await insertRequest(db, { playerId: P01 });
    const imported = await insertImport(db, { request });
    const event = await insertHistoricalEvent(db, { playerId: P01, originImportId: imported.id });
    await expect(read(await sheetOf([event.id]))).resolves.toBeNull();
  });

  it('writes and locks nothing, leaving every row that it reads as it was', async () => {
    const calendarEvent = await derived(nov13.gameId);
    const sheetId = await sheetOf([await detected(NOW), calendarEvent]);
    await insertExpectedGame(db, { alertSheetId: sheetId, gameId: nov13.gameId });
    const rows = async () => [
      await db.select().from(alertSheets),
      await db.select().from(alertSheetSections),
      await db.select().from(alertSheetEvents).orderBy(asc(alertSheetEvents.id)),
      await db.select().from(alertSheetExpectedGames),
      await db.select().from(alertSheetUpdates),
      await db.select().from(events).orderBy(asc(events.id)),
      await db.select().from(cases).orderBy(asc(cases.id)),
      await db.select().from(trackedCases),
      await db.select().from(followedPlayers),
      await db.select().from(games).orderBy(asc(games.id)),
    ];
    const before = await rows();
    await expect(read(sheetId)).resolves.not.toBeNull();
    expect(await rows()).toStrictEqual(before);
  });
});
