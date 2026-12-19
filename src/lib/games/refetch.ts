// The owner's forced refetch of the game statistics (module map §2.4, games; STA-44): one
// game, one season or a player's whole history, read again from the source whatever is
// stored, consolidated games included, every difference traced as a manual refetch
// (STA-34). A whole season refetched this way is the step of a source replacement
// (CL-TRV-14, CL-STA-23). Every request is a need of the fetch queue.
import { eq } from 'drizzle-orm';

import { games } from '@/lib/db';
import { err, ok } from '@/lib/result';
import { toEpochMs } from '@/lib/time';

import { enqueue } from './fetch-queue';
import { firstCoveredSeason } from './first-covered-season';
import { careerSeasons } from './history';

import type { FetchPriority } from './fetch-queue';
import type { SourceNotConfigured } from './history';
import type { Database, Transaction } from '@/lib/db';
import type { Result } from '@/lib/result';
import type { GameId, PlayerId } from '@/lib/stats-engine';
import type { Season } from '@/lib/stats-source';
import type { EpochMs } from '@/lib/time';

/** What the owner refetches (STA-44): a game, a season, or a player's whole history. */
export type RefetchScope =
  | Readonly<{ kind: 'game'; gameId: GameId }>
  | Readonly<{ kind: 'season'; season: Season }>
  | Readonly<{ kind: 'history'; playerId: PlayerId }>;

/** A refetch and the level of its need (STA-40), which a refetch follows (STA-44). */
export type RefetchNeed = RefetchScope & Readonly<{ priority: FetchPriority }>;

/** Why a refetch is refused: the game is gone, or the source is not configured. */
export type RefetchRefusal = SourceNotConfigured | Readonly<{ kind: 'game_not_found' }>;

/** Queues a manual refetch of a whole season: its games, then its box scores with its directory (STA-44). */
async function refetchSeason(
  db: Database | Transaction,
  season: Season,
  priority: FetchPriority,
): Promise<EpochMs> {
  const gamesAt = await enqueue(db, {
    kind: 'season_games',
    season,
    isManualRefetch: true,
    priority,
  });
  const linesAt = await enqueue(db, {
    kind: 'season_box_scores',
    season,
    isManualRefetch: true,
    priority,
  });
  return toEpochMs(Math.min(gamesAt, linesAt));
}

/** Queues a manual refetch of one game's box scores (STA-44), or refuses a game that is gone. */
async function refetchGame(
  db: Database | Transaction,
  { gameId, priority }: Readonly<{ gameId: GameId; priority: FetchPriority }>,
): Promise<Result<EpochMs, RefetchRefusal>> {
  const [game] = await db.select({ season: games.season }).from(games).where(eq(games.id, gameId));
  if (game === undefined) {
    return err({ kind: 'game_not_found' });
  }
  const { season } = game;
  return ok(
    await enqueue(db, {
      kind: 'season_box_scores',
      season,
      gameId,
      isManualRefetch: true,
      priority,
    }),
  );
}

/** Queues a manual refetch of every season where the directory lists the player, stored or not (STA-44). */
async function refetchHistory(
  db: Database | Transaction,
  { playerId, priority }: Readonly<{ playerId: PlayerId; priority: FetchPriority }>,
): Promise<Result<EpochMs | null, RefetchRefusal>> {
  const first = firstCoveredSeason();
  if (!first.ok) {
    return first;
  }
  const attempts: EpochMs[] = [];
  const career = await careerSeasons(db, { playerId, firstCovered: first.value });
  for (const { season } of career) {
    attempts.push(await refetchSeason(db, season, priority));
  }
  return ok(attempts.length === 0 ? null : toEpochMs(Math.min(...attempts)));
}

/**
 * Forces the refetch of one game, one season or a player's whole history at the level of
 * its need (STA-44, STA-40): each read sends no stored version and reads consolidated games
 * again, consuming quota, and every difference is traced as a manual refetch (STA-34). A
 * whole season is the primitive of a source replacement (CL-TRV-14, CL-STA-23). Gives the
 * earliest next attempt of its units, null for a history with no season to read.
 */
export async function requestRefetch(
  db: Database | Transaction,
  need: RefetchNeed,
): Promise<Result<EpochMs | null, RefetchRefusal>> {
  switch (need.kind) {
    case 'game': {
      return refetchGame(db, need);
    }
    case 'season': {
      return ok(await refetchSeason(db, need.season, need.priority));
    }
    case 'history': {
      return refetchHistory(db, need);
    }
  }
}
