import { and, eq, gt, or } from 'drizzle-orm';
import { describe, expect, it, onTestFinished } from 'vitest';

import { boxScores, createTestDatabase, games, teamSeasons } from '@/lib/db';
import { getEvent } from '@/lib/events';
import {
  birthdayOnNextGameDay,
  DATABASE_TEST_TIMEOUT_MS,
  insertBoxScores,
  insertLeagueSeason,
  insertPlayer,
} from '@/lib/testing';
import { toEpochMs } from '@/lib/time';

import { derivedGame } from './queries';

import type { Database } from '@/lib/db';
import type { CalendarDerivedEvent } from '@/lib/events';

// The first invented player's birthday game of 26 October 2026: his team, the Harbor City
// Herons, host the Redstone Comets.
const COMETS = 3;
const SEASON = '2026-27';
// The second invented player moves from the Pine Valley Lynx to the Comets on 3 November 2025.
const LYNX = 2;
const OTTERS = 4;
const TRADE_SEASON = '2025-26';
const TRADED_ON = '2025-11-03';
const SIXTH_TEAM = 6;
const EARLIER_SEASON = '2024-25';

/** A database of the test's own, closed when the test ends. */
async function testDatabase(): Promise<Database> {
  const database = await createTestDatabase();
  onTestFinished(database.close);
  return database.db;
}

/** The first invented player's birthday event, derived from the calendar, his box scores stored. */
async function birthdayEvent(db: Database): Promise<CalendarDerivedEvent> {
  const { player, event } = await birthdayOnNextGameDay(db);
  await insertBoxScores(db, { playerId: player.id, source: 'p01', season: SEASON });
  const read = await getEvent(db, event.id);
  if (read?.origin !== 'calendar') {
    throw new Error('The birthday event is not derived from the calendar.');
  }
  return read;
}

/**
 * The birthday event moved to the second invented player and to his first game for the
 * Comets after his trade of 3 November 2025 in which `home` hosts `away`, his box scores of
 * that season stored.
 */
async function tradedPlayerEvent(
  db: Database,
  { home, away }: Readonly<{ home: number; away: number }>,
): Promise<CalendarDerivedEvent> {
  const event = await birthdayEvent(db);
  await insertLeagueSeason(db, TRADE_SEASON);
  const traded = await insertPlayer(db, { source: 'p02' });
  await insertBoxScores(db, { playerId: traded.id, source: 'p02', season: TRADE_SEASON });
  const [faced] = await db
    .select({ id: games.id })
    .from(games)
    .where(
      and(
        eq(games.season, TRADE_SEASON),
        eq(games.homeTeamId, home),
        eq(games.awayTeamId, away),
        gt(games.gameDayOn, TRADED_ON),
      ),
    )
    .orderBy(games.gameDayOn)
    .limit(1);
  return { ...event, playerId: traded.id, derivedGameId: faced?.id ?? 0 };
}

/**
 * Gives the traded player of `event` a line for the Lynx in their first stored game after
 * the meeting, the meeting being their last game of 2025-26 that the database holds: he is
 * back with them in 2026-27, a stint that the meeting does not follow.
 */
async function playsForTheLynxAgain(db: Database, event: CalendarDerivedEvent): Promise<void> {
  const [meeting] = await db
    .select({ on: games.gameDayOn })
    .from(games)
    .where(eq(games.id, event.derivedGameId));
  const ofTheLynx = or(eq(games.homeTeamId, LYNX), eq(games.awayTeamId, LYNX));
  const [later] = await db
    .select({ id: games.id })
    .from(games)
    .where(and(ofTheLynx, gt(games.gameDayOn, meeting?.on ?? TRADED_ON)))
    .orderBy(games.gameDayOn)
    .limit(1);
  const [source] = await db
    .select({
      statsSource: boxScores.statsSource,
      ref: boxScores.sourcePlayerRef,
      fetchedAt: boxScores.fetchedAt,
    })
    .from(boxScores)
    .where(eq(boxScores.playerId, event.playerId))
    .limit(1);
  if (later === undefined || source === undefined) {
    throw new Error('The fixture holds no later Lynx game or no line of his.');
  }
  await db.insert(boxScores).values({
    playerId: event.playerId,
    gameId: later.id,
    statsSource: source.statsSource,
    sourcePlayerRef: source.ref,
    status: 'complete',
    teamId: LYNX,
    hasRoundedMinutes: false,
    fetchedAt: source.fetchedAt,
  });
}

/**
 * Makes the game of `event` final with the lines of both teams published, his line removed:
 * a game he did not play.
 */
async function missedBy(db: Database, event: CalendarDerivedEvent): Promise<void> {
  await db
    .update(games)
    .set({
      status: 'final',
      homeScore: 101,
      awayScore: 99,
      homeLinesPublished: true,
      awayLinesPublished: true,
    })
    .where(eq(games.id, event.derivedGameId));
  await db
    .delete(boxScores)
    .where(and(eq(boxScores.playerId, event.playerId), eq(boxScores.gameId, event.derivedGameId)));
}

/** A game of the Comets against the sixth team, which the first player's Herons do not play. */
async function gameOfOthers(db: Database) {
  await insertLeagueSeason(db, TRADE_SEASON);
  const [other] = await db
    .select()
    .from(games)
    .where(and(eq(games.homeTeamId, COMETS), eq(games.awayTeamId, SIXTH_TEAM)));
  if (other === undefined) {
    throw new Error('The fixture holds no game of the Comets against the sixth team.');
  }
  return other;
}

describe('derivedGame', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[CL-IHM-21] [CL-VUE-15] names the opponent of a birthday game he did not play', async () => {
    const db = await testDatabase();
    const event = await birthdayEvent(db);
    await missedBy(db, event);

    const game = await derivedGame(db, event, 'birthday');

    expect(game).toMatchObject({
      opponent: { venue: 'home', team: { location: 'Redstone', name: 'Comets' } },
      teams: null,
      lastGameForOpponentOn: null,
    });
  });

  it('[CL-IHM-21] [CL-VUE-15] [CL-TAX-18] names the former team he did not play against, with his last game for it', async () => {
    const db = await testDatabase();
    const event = await tradedPlayerEvent(db, { home: COMETS, away: LYNX });
    await missedBy(db, event);

    const game = await derivedGame(db, event, 'former_team');

    expect(game).toMatchObject({
      opponent: { venue: 'home', team: { location: 'Pine Valley', name: 'Lynx' } },
      teams: null,
      lastGameForOpponentOn: '2025-11-02',
    });
  });

  it('[CL-VUE-15] [CL-TAX-18] gives no day of a last game for a former team he never played for', async () => {
    const db = await testDatabase();
    const event = await birthdayEvent(db);

    const game = await derivedGame(db, event, 'former_team');

    expect(game).toMatchObject({
      opponent: { venue: 'home', team: { location: 'Redstone', name: 'Comets' } },
      lastGameForOpponentOn: null,
    });
  });

  it('[CL-VUE-15] [CL-TAX-18] gives the day of his last game for the former team he faces', async () => {
    const db = await testDatabase();
    const event = await tradedPlayerEvent(db, { home: COMETS, away: LYNX });

    const game = await derivedGame(db, event, 'former_team');

    expect(game).toMatchObject({
      opponent: { venue: 'home', team: { location: 'Pine Valley', name: 'Lynx' } },
      lastGameForOpponentOn: '2025-11-02',
    });
  });

  it("[CL-VUE-15] [CL-TAX-18] reads his own last game for the former team, never a teammate's there", async () => {
    const db = await testDatabase();
    const event = await tradedPlayerEvent(db, { home: COMETS, away: LYNX });
    // The tenth invented player, followed too, plays for the Lynx all season.
    const lynxPlayer = await insertPlayer(db, { source: 'p10' });
    await insertBoxScores(db, { playerId: lynxPlayer.id, source: 'p10', season: TRADE_SEASON });

    const game = await derivedGame(db, event, 'former_team');

    expect(game.lastGameForOpponentOn).toBe('2025-11-02');
  });

  it('[CL-VUE-15] [CL-TAX-18] reads his last game for the former team before the meeting, never one of a later stint', async () => {
    const db = await testDatabase();
    const event = await tradedPlayerEvent(db, { home: COMETS, away: LYNX });
    await playsForTheLynxAgain(db, event);

    const game = await derivedGame(db, event, 'former_team');

    expect(game).toMatchObject({
      opponent: { venue: 'home', team: { location: 'Pine Valley', name: 'Lynx' } },
      lastGameForOpponentOn: '2025-11-02',
    });
  });

  it('[CL-VUE-15] gives no day of a last game for a birthday event, even against a team he played for', async () => {
    const db = await testDatabase();
    const event = await tradedPlayerEvent(db, { home: COMETS, away: LYNX });

    const game = await derivedGame(db, event, 'birthday');

    expect(game).toMatchObject({
      opponent: { venue: 'home', team: { location: 'Pine Valley', name: 'Lynx' } },
      lastGameForOpponentOn: null,
    });
  });

  it('[CL-IHM-21] [CL-VUE-15] gives an away game with the home team as his opponent', async () => {
    const db = await testDatabase();
    const event = await tradedPlayerEvent(db, { home: OTTERS, away: COMETS });

    const game = await derivedGame(db, event, 'former_team');

    expect(game).toMatchObject({
      opponent: { venue: 'away', team: { location: 'Lakeport', name: 'Otters' } },
      lastGameForOpponentOn: null,
    });
  });

  it('[CL-VUE-15] [CL-IHM-21] names the opponent as the season of the game named him, never as another stored season', async () => {
    const db = await testDatabase();
    const event = await tradedPlayerEvent(db, { home: COMETS, away: LYNX });
    await insertLeagueSeason(db, EARLIER_SEASON);
    const lynxIn = (season: string) =>
      and(eq(teamSeasons.teamId, LYNX), eq(teamSeasons.season, season));
    // The Lynx carry another name in the season before the meeting's and in the one after;
    // the meeting's own row, rewritten unchanged, comes last in storage order.
    await db
      .update(teamSeasons)
      .set({ location: 'Old Valley', name: 'Bobcats' })
      .where(lynxIn(EARLIER_SEASON));
    await db
      .update(teamSeasons)
      .set({ location: 'New Valley', name: 'Pumas' })
      .where(lynxIn(SEASON));
    await db
      .update(teamSeasons)
      .set({ location: 'Pine Valley', name: 'Lynx' })
      .where(lynxIn(TRADE_SEASON));

    const game = await derivedGame(db, event, 'former_team');

    expect(game.opponent).toStrictEqual({
      venue: 'home',
      team: { location: 'Pine Valley', name: 'Lynx' },
    });
  });

  it('[CL-VUE-15] gives the two teams, and no opponent, for a game that his team games do not place him in', async () => {
    const db = await testDatabase();
    const event = await birthdayEvent(db);
    const other = await gameOfOthers(db);

    const game = await derivedGame(db, { ...event, derivedGameId: other.id }, 'birthday');

    expect(game).toStrictEqual({
      tipOff: {
        scheduledStartAt: toEpochMs(other.scheduledStartAt.getTime()),
        isStartTimeTbd: false,
      },
      opponent: null,
      teams: {
        home: { location: 'Redstone', name: 'Comets' },
        away: { location: 'Ridgeview', name: 'Gulls' },
      },
      lastGameForOpponentOn: null,
    });
  });

  it('[CL-VUE-15] gives neither opponent nor teams for a game that his team games do not place him in while the schedule names no away team', async () => {
    const db = await testDatabase();
    const event = await birthdayEvent(db);
    const other = await gameOfOthers(db);
    await db.update(games).set({ awayTeamId: null }).where(eq(games.id, other.id));

    const game = await derivedGame(db, { ...event, derivedGameId: other.id }, 'birthday');

    expect(game).toMatchObject({ opponent: null, teams: null, lastGameForOpponentOn: null });
  });

  it('[CL-VUE-15] gives neither opponent nor teams for a game that his team games do not place him in while the schedule names no home team', async () => {
    const db = await testDatabase();
    const event = await birthdayEvent(db);
    const other = await gameOfOthers(db);
    await db.update(games).set({ homeTeamId: null }).where(eq(games.id, other.id));

    const game = await derivedGame(db, { ...event, derivedGameId: other.id }, 'birthday');

    expect(game).toMatchObject({ opponent: null, teams: null, lastGameForOpponentOn: null });
  });

  it('[CL-VUE-15] gives neither opponent nor teams for a game that places him while the schedule names no opponent', async () => {
    const db = await testDatabase();
    const event = await birthdayEvent(db);
    await db.update(games).set({ awayTeamId: null }).where(eq(games.id, event.derivedGameId));

    const game = await derivedGame(db, event, 'birthday');

    expect(game).toMatchObject({ opponent: null, teams: null, lastGameForOpponentOn: null });
  });

  it('[CL-VUE-15] names the two teams as the season of the game named them, never as another stored season', async () => {
    const db = await testDatabase();
    const event = await birthdayEvent(db);
    // The sixth team was the Seaport Gulls before 2025-26, the Ridgeview Gulls from then on.
    await insertLeagueSeason(db, EARLIER_SEASON);
    const other = await gameOfOthers(db);

    const game = await derivedGame(db, { ...event, derivedGameId: other.id }, 'birthday');

    expect(game.teams?.away).toStrictEqual({ location: 'Ridgeview', name: 'Gulls' });
  });

  it('refuses an event whose game the database does not hold, a bug', async () => {
    const db = await testDatabase();
    const event = await birthdayEvent(db);

    await expect(derivedGame(db, { ...event, derivedGameId: 0 }, 'birthday')).rejects.toThrow(
      'A calendar-derived event names a game that the database does not hold.',
    );
  });

  it('refuses a game whose opponent has no name that season, a bug', async () => {
    const db = await testDatabase();
    const event = await birthdayEvent(db);
    await db
      .delete(teamSeasons)
      .where(and(eq(teamSeasons.teamId, COMETS), eq(teamSeasons.season, SEASON)));

    await expect(derivedGame(db, event, 'birthday')).rejects.toThrow(
      'A stored game names a team that has no name that season.',
    );
  });
});
