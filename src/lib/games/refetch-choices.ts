// What the refetch of the status screen offers (STA-44, IHM-70): the recent games, the
// seasons and the players that the owner chooses from, each with the level of its need, so
// that the levels of CL-STA-36 are written here once. The screen shows these choices and its
// action accepts nothing else.
import 'server-only';

import { and, asc, desc, eq, gte, inArray, or } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import { followedPlayers, games, statsSourceMappings, teamSeasons } from '@/lib/db';
import { addDays, gameDay } from '@/lib/time';

import { STATS_SOURCE } from './directory';
import { firstCoveredSeason } from './first-covered-season';
import { coveredSeasons } from './queries';
import { currentSeasonOf, instant, seasonSpans } from './stored-schedule';

import type { FetchPriority } from './fetch-queue';
import type { Reader } from './stored-schedule';
import type { GameId, PlayerId } from '@/lib/stats-engine';
import type { Season } from '@/lib/stats-source';
import type { EpochMs } from '@/lib/time';

/** A team of a game offered, under its names of the season of the game (JOU-08). */
type OfferedTeam = Readonly<{ location: string; name: string }>;

/** A recent final game, its start as `formatGameTime` reads it, and its two teams. */
type OfferedGame = Readonly<{
  id: GameId;
  scheduledStartAt: EpochMs;
  isStartTimeTbd: boolean;
  homeTeam: OfferedTeam;
  awayTeam: OfferedTeam;
  priority: FetchPriority;
}>;

/** A season that the source covers. */
type OfferedSeason = Readonly<{ season: Season; priority: FetchPriority }>;

/** A followed player, whose whole history is refetched. */
type OfferedPlayer = Readonly<{ id: PlayerId; displayName: string; priority: FetchPriority }>;

/** What the owner can refetch from the status screen, each choice with the level of its need (STA-44, CL-STA-36). */
export type RefetchChoices = Readonly<{
  games: readonly OfferedGame[];
  seasons: readonly OfferedSeason[];
  players: readonly OfferedPlayer[];
}>;

// The levels of STA-40 that a refetch follows (CL-STA-36): a game or a season of the current
// season goes with the past day's results and the corrections, an earlier season or a whole
// history with the rest of the career.
const CURRENT_SEASON_LEVEL: FetchPriority = 3;
const CAREER_LEVEL: FetchPriority = 5;

// How far back the games offered go, in US days: an older game is refetched with its season
// or from the page of its player (CL-STA-33).
const RECENT_GAME_DAYS = 14;

const homeTeams = alias(teamSeasons, 'home_teams');
const awayTeams = alias(teamSeasons, 'away_teams');

// A followed player's mapping to the source in use, established: that player is read
// from it (STA-03).
const establishedMapping = and(
  eq(statsSourceMappings.playerId, followedPlayers.id),
  eq(statsSourceMappings.statsSource, STATS_SOURCE),
  eq(statsSourceMappings.status, 'established'),
);

/** The final games of the last days that the current team of a player read from the source played, the latest first. */
async function recentGames(db: Reader, at: EpochMs): Promise<readonly OfferedGame[]> {
  const followedTeams = db
    .select({ teamId: followedPlayers.currentTeamId })
    .from(followedPlayers)
    .innerJoin(statsSourceMappings, establishedMapping);
  const oldestDay = addDays(gameDay(at), -RECENT_GAME_DAYS);
  const ofFollowedTeam = or(
    inArray(games.homeTeamId, followedTeams),
    inArray(games.awayTeamId, followedTeams),
  );
  const rows = await db
    .select({
      id: games.id,
      scheduledStartAt: games.scheduledStartAt,
      isStartTimeTbd: games.isStartTimeTbd,
      homeTeam: { location: homeTeams.location, name: homeTeams.name },
      awayTeam: { location: awayTeams.location, name: awayTeams.name },
    })
    .from(games)
    // The games of a season are stored with the names of its teams, so no game is left out here.
    .innerJoin(
      homeTeams,
      and(eq(homeTeams.teamId, games.homeTeamId), eq(homeTeams.season, games.season)),
    )
    .innerJoin(
      awayTeams,
      and(eq(awayTeams.teamId, games.awayTeamId), eq(awayTeams.season, games.season)),
    )
    .where(and(eq(games.status, 'final'), gte(games.gameDayOn, oldestDay), ofFollowedTeam))
    .orderBy(desc(games.scheduledStartAt), desc(games.id));
  return rows.map((row) => ({
    ...row,
    scheduledStartAt: instant(row.scheduledStartAt),
    priority: CURRENT_SEASON_LEVEL,
  }));
}

/**
 * The seasons that the source covers, the latest first; none while it is not configured
 * (STA-45, CL-STA-22). While the stored spans cannot tell the current season (CL-STA-28), it
 * is the later of its two candidates that is stored. Seasons, named by their years, sort as
 * they were played.
 */
async function seasonsToOffer(db: Reader, at: EpochMs): Promise<readonly OfferedSeason[]> {
  const first = firstCoveredSeason();
  if (!first.ok) {
    return [];
  }
  const stored = await coveredSeasons(db, { at, firstCoveredSeason: first.value });
  const told = currentSeasonOf(await seasonSpans(db), gameDay(at));
  const current = told.ok
    ? told.value
    : told.error.candidates.findLast((candidate) =>
        stored.some(({ season }) => season === candidate),
      );
  return stored
    .filter(({ coverage }) => coverage === 'covered')
    .map(({ season }) => ({
      season,
      priority: current !== undefined && season >= current ? CURRENT_SEASON_LEVEL : CAREER_LEVEL,
    }))
    .toReversed();
}

/** The followed players read from the source, whatever their status, by name (STA-03, STA-44). */
async function playersToOffer(db: Reader): Promise<readonly OfferedPlayer[]> {
  const rows = await db
    .select({ id: followedPlayers.id, displayName: followedPlayers.displayName })
    .from(followedPlayers)
    .innerJoin(statsSourceMappings, establishedMapping)
    .orderBy(asc(followedPlayers.displayNameNormalized), asc(followedPlayers.id));
  return rows.map((row) => ({ ...row, priority: CAREER_LEVEL }));
}

/**
 * What the owner can refetch from the status screen at `at` (STA-44, IHM-70), each choice
 * with the level of its need (STA-40, CL-STA-36): the final games of the last 14 days, in US
 * days, of the current teams of the followed players whose mapping is established; the
 * seasons that the source covers; and those players, for their whole history.
 */
export async function refetchChoices(db: Reader, at: EpochMs): Promise<RefetchChoices> {
  return {
    games: await recentGames(db, at),
    seasons: await seasonsToOffer(db, at),
    players: await playersToOffer(db),
  };
}
