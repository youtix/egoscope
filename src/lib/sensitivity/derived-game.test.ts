import { and, asc, eq, gte, or } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from 'vitest';

import {
  boxScores,
  cases,
  createTestDatabase,
  events,
  followedPlayers,
  games,
  teamSeasons,
  teamSourceRefs,
} from '@/lib/db';
import {
  birthdayOnNextGameDay,
  DATABASE_TEST_TIMEOUT_MS,
  insertBoxScores,
  insertEventType,
  insertLeagueSeason,
  insertPlayer,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { derivedGamesOf } from './derived-game';

import type { Database } from '@/lib/db';
import type { BirthdayGame } from '@/lib/testing';

const AT = toEpochMs(Date.UTC(2026, 10, 20, 8, 15));
// The season in which the second invented player leaves the Pine Valley Lynx, the
// league's team 2, for the Redstone Comets, team 3, on 3 November 2025.
const TRADE_SEASON = '2025-26';
const TRADED_ON = '2025-11-03';
const FORMER_TEAM = 'former-team';
const RECORDED_AT = new Date(AT);
// The birthday game: Monday 26 October 2026, 19:30 New York time, the Redstone Comets at
// the Harbor City Herons, the first invented player's team.
const BIRTHDAY_TIP_OFF = Date.UTC(2026, 9, 26, 23, 30);
const HERONS = { teamId: 1, location: 'Harbor City', name: 'Herons', abbreviation: 'HCH' };
const LYNX = { teamId: 2, location: 'Pine Valley', name: 'Lynx', abbreviation: 'PVL' };
const COMETS = { teamId: 3, location: 'Redstone', name: 'Comets', abbreviation: 'RSC' };
// His last game for the Lynx, the day before the trade, and the one before it, three days
// earlier, a round of the league being played every three days.
const DEPARTURE_DAY = '2025-11-02';
const GAME_BEFORE_DEPARTURE_DAY = '2025-10-30';
// The season of the birthday game, whose games birthdayOnNextGameDay stores: he goes back
// to the Lynx there in one of the tests.
const RETURN_SEASON = '2026-27';
// A line of a game he played, 30 minutes on court.
const PLAYED_LINE = {
  sourcePlayerRef: 'p02',
  status: 'complete',
  minutes: 30,
  seconds: 0,
  hasRoundedMinutes: false,
  points: 12,
  fieldGoalsMade: 5,
  fieldGoalsAttempted: 11,
  threePointersMade: 1,
  freeThrowsMade: 1,
  freeThrowsAttempted: 2,
  offensiveRebounds: 1,
  defensiveRebounds: 4,
  assists: 3,
  steals: 1,
  blocks: 0,
  turnovers: 2,
  personalFouls: 2,
  ejected: false,
} as const;

/** `value`, which the test expects to be there. */
function present<T>(value: T | undefined): T {
  if (value === undefined) {
    throw new Error('Expected a value.');
  }
  return value;
}

describe('a derived game', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  type GameRow = typeof games.$inferSelect;
  type Derived = Readonly<{ caseId: number; eventId: number }>;

  let db: Database;
  let birthday: BirthdayGame;
  let tradedId: string;
  let close: () => Promise<void>;

  /** The application's identifier of the league's team `ref`. */
  async function teamOf(ref: string): Promise<number> {
    const [row] = await db
      .select({ id: teamSourceRefs.teamId })
      .from(teamSourceRefs)
      .where(eq(teamSourceRefs.sourceTeamRef, ref));
    return present(row).id;
  }

  /** The first game of the trade season between the league's teams `one` and `other` from the trade on. */
  async function meetingOf(one: string, other: string): Promise<GameRow> {
    const [first, second] = [await teamOf(one), await teamOf(other)];
    const firstAtHome = and(eq(games.homeTeamId, first), eq(games.awayTeamId, second));
    const secondAtHome = and(eq(games.homeTeamId, second), eq(games.awayTeamId, first));
    const fromTheTrade = and(eq(games.season, TRADE_SEASON), gte(games.gameDayOn, TRADED_ON));
    const [row] = await db
      .select()
      .from(games)
      .where(and(fromTheTrade, or(firstAtHome, secondAtHome)))
      .orderBy(asc(games.scheduledStartAt));
    return present(row);
  }

  /** A case of the traded player derived from the calendar at `game`, with its one event. */
  async function deriveAt(game: GameRow): Promise<Derived> {
    const [tracked] = await db
      .insert(cases)
      .values({
        playerId: tradedId,
        eventTypeId: FORMER_TEAM,
        origin: 'historical',
        status: 'awaiting_game',
        statusReason: 'statistics_pending',
        referenceInstantOrigin: 'known_in_advance',
        measuredGameId: game.id,
        createdAt: RECORDED_AT,
        computedAt: RECORDED_AT,
      })
      .returning();
    const caseId = present(tracked).id;
    const [event] = await db
      .insert(events)
      .values({
        playerId: tradedId,
        eventTypeId: FORMER_TEAM,
        sheetEventTypeId: FORMER_TEAM,
        sheetVersionNumber: 1,
        origin: 'calendar',
        referenceDateOn: game.gameDayOn,
        description: 'The player meets a team he played for.',
        derivedGameId: game.id,
        caseId,
        createdAt: RECORDED_AT,
        updatedAt: RECORDED_AT,
      })
      .returning();
    return { caseId, eventId: present(event).id };
  }

  /** The event derived at his first meeting with the Lynx after the trade, which an earlier test writes. */
  async function derivedAtReunion(): Promise<Derived> {
    const reunion = await meetingOf('3', '2');
    const [event] = await db
      .select({ caseId: events.caseId, eventId: events.id })
      .from(events)
      .where(and(eq(events.playerId, tradedId), eq(events.derivedGameId, reunion.id)));
    const { caseId, eventId } = present(event);
    return { caseId: present(caseId ?? undefined), eventId };
  }

  /** The games that the Lynx, the league's team 2, play. */
  async function gamesOfTheLynx() {
    const lynx = await teamOf('2');
    return or(eq(games.homeTeamId, lynx), eq(games.awayTeamId, lynx));
  }

  /** His line of his last game for the Lynx, the day before the trade. */
  async function departureLine() {
    const ofTheLynx = await gamesOfTheLynx();
    const [row] = await db
      .select({ line: boxScores })
      .from(boxScores)
      .innerJoin(games, eq(games.id, boxScores.gameId))
      .where(and(eq(boxScores.playerId, tradedId), eq(games.gameDayOn, DEPARTURE_DAY), ofTheLynx));
    return present(row).line;
  }

  /** The derived game of the event of `derived`, as its case's detail reads it. */
  async function derivedGameOf({ caseId, eventId }: Derived) {
    const derived = await derivedGamesOf(db, caseId);
    return derived.get(eventId);
  }

  beforeAll(async () => {
    const database = await createTestDatabase();
    const restoreClock = installFakeClock(fixedClock(AT));
    db = database.db;
    birthday = await birthdayOnNextGameDay(db);
    await insertEventType(db, {
      id: FORMER_TEAM,
      name: 'Game against a former team',
      datingRule: 'The day of the game.',
      genericExample: 'A player meets a team he played for.',
      knownInAdvance: true,
      calendarDerivation: 'former_team',
    });
    await insertLeagueSeason(db, TRADE_SEASON);
    const traded = await insertPlayer(db, { source: 'p02' });
    tradedId = traded.id;
    await insertBoxScores(db, { playerId: tradedId, source: 'p02', season: TRADE_SEASON });
    close = async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);
  afterAll(async () => close());

  it('[CL-VUE-15] [CL-TAX-18] gives a birthday its game, its tip-off, its two teams and the recorded day and month of birth', async () => {
    const derived = { caseId: birthday.tracked.id, eventId: birthday.event.id };

    await expect(derivedGameOf(derived)).resolves.toStrictEqual({
      id: birthday.gameId,
      gameDay: '2026-10-26',
      scheduledStartAt: BIRTHDAY_TIP_OFF,
      isStartTimeTbd: false,
      teams: { away: COMETS, home: HERONS },
      basis: { kind: 'birthday', month: 10, day: 26 },
    });
  });

  it('[CL-VUE-15] [CL-JOU-16] gives a birthday no basis once the birthday is no longer recorded', async () => {
    const { player } = birthday;
    await db
      .update(followedPlayers)
      .set({ birthdayMonth: null, birthdayDay: null, birthdayOrigin: null })
      .where(eq(followedPlayers.id, player.id));

    const derived = await derivedGameOf({
      caseId: birthday.tracked.id,
      eventId: birthday.event.id,
    });

    expect(derived?.basis).toBeNull();
    await db
      .update(followedPlayers)
      .set({
        birthdayMonth: player.birthdayMonth,
        birthdayDay: player.birthdayDay,
        birthdayOrigin: player.birthdayOrigin,
      })
      .where(eq(followedPlayers.id, player.id));
  });

  it('[CL-VUE-15] [CL-TAX-18] [CL-JOU-18] gives his first meeting with a former team the team and the day of his last game for it', async () => {
    const reunion = await meetingOf('3', '2');

    const derived = await derivedGameOf(await deriveAt(reunion));

    expect(derived).toStrictEqual({
      id: reunion.id,
      gameDay: reunion.gameDayOn,
      scheduledStartAt: reunion.scheduledStartAt.getTime(),
      isStartTimeTbd: false,
      teams: { away: LYNX, home: COMETS },
      basis: { kind: 'former_team', formerTeam: LYNX, departureDay: DEPARTURE_DAY },
    });
  });

  it('[CL-VUE-15] names no former team while its name that season is not stored, and gives the day of his last game for it', async () => {
    const reunion = await derivedAtReunion();
    const lynx = await teamOf('2');
    const [name] = await db
      .delete(teamSeasons)
      .where(and(eq(teamSeasons.teamId, lynx), eq(teamSeasons.season, TRADE_SEASON)))
      .returning();

    const derived = await derivedGameOf(reunion);

    expect(derived).toMatchObject({
      teams: null,
      basis: { kind: 'former_team', formerTeam: null, departureDay: DEPARTURE_DAY },
    });
    await db.insert(teamSeasons).values(present(name));
  });

  it('[CL-VUE-15] [CL-TAX-18] gives no basis to a meeting with a team he never played for, nor to a game of two other teams', async () => {
    const neverHis = await deriveAt(await meetingOf('3', '5'));
    const notHisTeams = await deriveAt(await meetingOf('5', '6'));

    const derived = await Promise.all(
      [neverHis, notHisTeams].map(async (one) => derivedGameOf(one)),
    );

    expect(derived.map((game) => game?.basis)).toStrictEqual([null, null]);
  });

  it('[CL-VUE-15] [CL-TAX-18] dates his departure by the last game he played for the former team, not by a later game of it that he missed', async () => {
    const missed = await departureLine();
    await db.delete(boxScores).where(eq(boxScores.id, missed.id));
    onTestFinished(async () => {
      await insertBoxScores(db, { playerId: tradedId, source: 'p02', season: TRADE_SEASON });
    });

    const derived = await derivedGameOf(await derivedAtReunion());

    expect(derived?.basis).toStrictEqual({
      kind: 'former_team',
      formerTeam: LYNX,
      departureDay: GAME_BEFORE_DEPARTURE_DAY,
    });
  });

  it('[CL-VUE-15] dates his departure in the stint the meeting follows, not by a game he plays for the former team after it', async () => {
    const { statsSource, fetchedAt } = await departureLine();
    const lynx = await teamOf('2');
    const ofTheLynx = await gamesOfTheLynx();
    const [comeback] = await db
      .select({ id: games.id })
      .from(games)
      .where(and(eq(games.season, RETURN_SEASON), eq(games.status, 'final'), ofTheLynx))
      .orderBy(asc(games.scheduledStartAt));
    const [line] = await db
      .insert(boxScores)
      .values({
        ...PLAYED_LINE,
        playerId: tradedId,
        gameId: present(comeback).id,
        statsSource,
        teamId: lynx,
        fetchedAt,
      })
      .returning({ id: boxScores.id });
    onTestFinished(async () => {
      await db.delete(boxScores).where(eq(boxScores.id, present(line).id));
    });

    const derived = await derivedGameOf(await derivedAtReunion());

    expect(derived?.basis).toStrictEqual({
      kind: 'former_team',
      formerTeam: LYNX,
      departureDay: DEPARTURE_DAY,
    });
  });

  it('[CL-VUE-15] reads the derived games of the events of its own case alone', async () => {
    const derived = await derivedGamesOf(db, birthday.tracked.id);

    expect({ size: derived.size, hasItsEvent: derived.has(birthday.event.id) }).toStrictEqual({
      size: 1,
      hasItsEvent: true,
    });
  });
});
