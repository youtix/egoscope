import 'server-only';

import { firstCoveredSeason, gameLog, indicators, seasonsOf, seasonSpans } from '@/lib/games';
import { gameDayStart, toEpochMs, toIsoDate } from '@/lib/time';

import type { Database } from '@/lib/db';
import type { StoredGame } from '@/lib/games';
import type { PlayerIndicators, TeamGame, TeamId } from '@/lib/stats-engine';
import type { EpochMs } from '@/lib/time';

/**
 * What the games block and its refetch read of a player (STA-46, STA-44, CL-STA-33): his
 * stored indicators, null until first stored; his team games of the season that they
 * name; and the seasons where the player directory lists him.
 */
export type PlayerSeason = Readonly<{
  indicators: PlayerIndicators | null;
  seasonGames: readonly TeamGame<StoredGame>[];
  seasons: readonly string[];
}>;

// The instant just before the US day of a season's first game, after which `gameLog` reads,
// so that a first game whose time is to be determined, deemed to start at 00:00 US Eastern
// time on its day, is read too (STA-31).
const JUST_BEFORE_MS = 1;

/** His team games of `season`, in order, from the first day of its span on; none while the season has no span. */
async function teamGamesOf(
  db: Database,
  playerId: string,
  season: string,
): Promise<readonly TeamGame<StoredGame>[]> {
  const spans = await seasonSpans(db);
  const span = spans.find((stored) => stored.season === season);
  if (span === undefined) {
    return [];
  }
  const after = toEpochMs(gameDayStart(toIsoDate(span.firstGameOn)) - JUST_BEFORE_MS);
  const log = await gameLog(db, playerId, after);
  return log.filter(({ game }) => game.season === season);
}

/** The seasons where the player directory lists him, oldest first; none while the source is not configured (STA-41, STA-45). */
async function seasonsOfPlayer(
  db: Database,
  playerId: string,
  at: EpochMs,
): Promise<readonly string[]> {
  const first = firstCoveredSeason();
  if (!first.ok) {
    return [];
  }
  const covered = await seasonsOf(db, playerId, { at, firstCoveredSeason: first.value });
  return covered.map(({ season }) => season);
}

/**
 * The player's indicators, his team games of the season that they name, and his seasons
 * at `at` (STA-46, STA-44, CL-STA-33), which the block shows and the refetch checks.
 */
export async function playerSeason(
  db: Database,
  playerId: string,
  at: EpochMs,
): Promise<PlayerSeason> {
  const stored = await indicators(db, playerId);
  const seasonGames =
    stored === null ? [] : await teamGamesOf(db, playerId, stored.indicatorSeason);
  return { indicators: stored, seasonGames, seasons: await seasonsOfPlayer(db, playerId, at) };
}

/** The games of his season that a refetch offers: those that are final, whose box scores the source holds (STA-44). */
export function refetchableGames(
  seasonGames: readonly TeamGame<StoredGame>[],
): readonly TeamGame<StoredGame>[] {
  return seasonGames.filter(({ game }) => game.status === 'final');
}

/**
 * His team in the postseason of his season, the team of his last play-in or playoff game,
 * or null while his team plays none that season (STA-18, CL-STA-02).
 */
export function postseasonTeamOf(seasonGames: readonly TeamGame<StoredGame>[]): TeamId | null {
  return seasonGames.findLast(({ game }) => game.phase !== 'regular_season')?.teamId ?? null;
}
