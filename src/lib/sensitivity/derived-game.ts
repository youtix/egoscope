// The game that a calendar-derived event is derived from, as its case's detail shows it in
// place of the event's sources (CL-VUE-15): its date and tip-off, its two teams, and the
// basis of the derivation, read from the player's birthday and box scores (data model,
// events-and-cases section 4).
import { and, eq } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import { events, eventTypes, followedPlayers, games, teamSeasons } from '@/lib/db';
import { gameLog } from '@/lib/games';
import { gameDay, toEpochMs, toIsoDate } from '@/lib/time';

import type { Database, Transaction } from '@/lib/db';
import type { TeamName } from '@/lib/games';
import type { EpochMs, IsoDate } from '@/lib/time';

type Reader = Database | Transaction;

/** The two teams of a game, under their names of its season (JOU-08). */
export type GameTeams = Readonly<{ away: TeamName; home: TeamName }>;

/**
 * Why the calendar derived the game (CL-VUE-15, CL-TAX-18): the player's recorded day and
 * month of birth; or the former team he meets, null while its name that season is not
 * stored, and the day of his departure, his last game for it in the stint that the
 * meeting follows.
 */
export type DerivationBasis =
  | Readonly<{ kind: 'birthday'; month: number; day: number }>
  | Readonly<{ kind: 'former_team'; formerTeam: TeamName | null; departureDay: IsoDate }>;

/**
 * The game a calendar-derived event is derived from (CL-VUE-15): its day, its start and
 * whether its time is to be determined; its two teams, null while their names that
 * season are not stored; and the basis of the derivation, null when the stored data no
 * longer gives it, as when the birthday was erased since.
 */
export type DerivedGame = Readonly<{
  id: number;
  gameDay: IsoDate;
  scheduledStartAt: EpochMs;
  isStartTimeTbd: boolean;
  teams: GameTeams | null;
  basis: DerivationBasis | null;
}>;

// The names of the two teams of the derived game, that season.
const awayTeams = alias(teamSeasons, 'away_teams');
const homeTeams = alias(teamSeasons, 'home_teams');

// The name of each team that season, as its alias holds it (JOU-08). Drizzle types each
// alias by its own name, so the two selections are written out rather than shared.
const awayName = {
  teamId: awayTeams.teamId,
  name: awayTeams.name,
  location: awayTeams.location,
  abbreviation: awayTeams.abbreviation,
};
const homeName = {
  teamId: homeTeams.teamId,
  name: homeTeams.name,
  location: homeTeams.location,
  abbreviation: homeTeams.abbreviation,
};

// Every team game starts after the first instant of the epoch: the source's seasons are later.
const BEFORE_EVERY_GAME = toEpochMs(0);

type DerivedRow = Readonly<{ playerId: string; gameId: number }>;

/** His recorded day and month of birth, or null while none is recorded (CL-JOU-16). */
async function birthdayBasis(db: Reader, playerId: string): Promise<DerivationBasis | null> {
  const [player] = await db
    .select({ month: followedPlayers.birthdayMonth, day: followedPlayers.birthdayDay })
    .from(followedPlayers)
    .where(eq(followedPlayers.id, playerId));
  return player === undefined || player.month === null || player.day === null
    ? null
    : { kind: 'birthday', month: player.month, day: player.day };
}

/**
 * The former team that the game meets and his departure from it, the last game he played
 * for it before the game, as formerTeamGames finds them (CL-TAX-18, CL-JOU-18), or null
 * when his team games no longer give them.
 */
async function formerTeamBasis(
  db: Reader,
  row: DerivedRow,
  teams: GameTeams | null,
): Promise<DerivationBasis | null> {
  const log = await gameLog(db, row.playerId, BEFORE_EVERY_GAME);
  const position = log.findIndex(({ game }) => game.id === row.gameId);
  const his = log[position];
  if (his === undefined) {
    return null;
  }
  const { homeTeamId, awayTeamId } = his.game;
  const formerTeamId = his.teamId === homeTeamId ? awayTeamId : homeTeamId;
  const departure = log
    .slice(0, position)
    .findLast(({ teamId, participation }) => teamId === formerTeamId && participation === 'played');
  if (departure === undefined) {
    return null;
  }
  const formerTeam = formerTeamId === homeTeamId ? teams?.home : teams?.away;
  return {
    kind: 'former_team',
    formerTeam: formerTeam ?? null,
    departureDay: gameDay(toEpochMs(departure.game.scheduledStartAt)),
  };
}

/**
 * The games that the calendar-derived events of case `caseId` are derived from, by event
 * (CL-VUE-15, CL-TAX-18): each with its day and tip-off, its two teams, and the basis of
 * the derivation by the rule of the event's type, the recorded birthday or the day of his
 * last game for the former team.
 */
export async function derivedGamesOf(
  db: Reader,
  caseId: number,
): Promise<ReadonlyMap<number, DerivedGame>> {
  const rows = await db
    .select({
      eventId: events.id,
      playerId: events.playerId,
      derivation: eventTypes.calendarDerivation,
      game: games,
      away: awayName,
      home: homeName,
    })
    .from(events)
    .innerJoin(games, eq(games.id, events.derivedGameId))
    .innerJoin(eventTypes, eq(eventTypes.id, events.eventTypeId))
    .leftJoin(
      awayTeams,
      and(eq(awayTeams.teamId, games.awayTeamId), eq(awayTeams.season, games.season)),
    )
    .leftJoin(
      homeTeams,
      and(eq(homeTeams.teamId, games.homeTeamId), eq(homeTeams.season, games.season)),
    )
    .where(eq(events.caseId, caseId));
  const derived = await Promise.all(
    rows.map(async ({ eventId, playerId, derivation, game, away, home }) => {
      const teams = away === null || home === null ? null : { away, home };
      const row = { playerId, gameId: game.id };
      const basis =
        derivation === 'birthday'
          ? await birthdayBasis(db, playerId)
          : await formerTeamBasis(db, row, teams);
      const derivedGame: DerivedGame = {
        id: game.id,
        gameDay: toIsoDate(game.gameDayOn),
        scheduledStartAt: toEpochMs(game.scheduledStartAt.getTime()),
        isStartTimeTbd: game.isStartTimeTbd,
        teams,
        basis,
      };
      return [eventId, derivedGame] as const;
    }),
  );
  return new Map(derived);
}
