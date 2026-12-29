// The owner's forced refetch of the game statistics (module map §2.4, games; STA-44): one
// game, one season or a player's whole history, read again from the source whatever is
// stored, consolidated games included, every difference traced as a manual refetch
// (STA-34). A whole season refetched this way is the step of a source replacement
// (CL-TRV-14, CL-STA-23). Every request is a need of the fetch queue, and an entry of the
// activity journal (TRV-41).
import { eq } from 'drizzle-orm';

import { games } from '@/lib/db';
import { record } from '@/lib/journal';
import { err, ok } from '@/lib/result';

import { enqueue, enqueueAll } from './fetch-queue';
import { firstCoveredSeason } from './first-covered-season';
import { careerSeasons } from './history';

import type { FetchNeed, FetchPriority } from './fetch-queue';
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

/** The needs of a manual refetch of a whole season: its games, then its box scores with its directory (STA-44). */
const seasonNeeds = (season: Season, priority: FetchPriority): readonly FetchNeed[] =>
  (['season_games', 'season_box_scores'] as const).map((kind) => ({
    kind,
    season,
    isManualRefetch: true,
    priority,
  }));

/** Queues a manual refetch of one game's box scores (STA-44), or refuses a game that is gone. */
async function refetchGame(
  tx: Transaction,
  { gameId, priority }: Readonly<{ gameId: GameId; priority: FetchPriority }>,
): Promise<Result<EpochMs, RefetchRefusal>> {
  const [game] = await tx.select({ season: games.season }).from(games).where(eq(games.id, gameId));
  if (game === undefined) {
    return err({ kind: 'game_not_found' });
  }
  const { season } = game;
  return ok(
    await enqueue(tx, {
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
  tx: Transaction,
  { playerId, priority }: Readonly<{ playerId: PlayerId; priority: FetchPriority }>,
): Promise<Result<EpochMs | null, RefetchRefusal>> {
  const first = firstCoveredSeason();
  if (!first.ok) {
    return first;
  }
  const career = await careerSeasons(tx, { playerId, firstCovered: first.value });
  return ok(
    await enqueueAll(
      tx,
      career.flatMap(({ season }) => seasonNeeds(season, priority)),
    ),
  );
}

/** Queues the units of `need`, whatever its scope: the answer of `requestRefetch`. */
async function queueRefetch(
  tx: Transaction,
  need: RefetchNeed,
): Promise<Result<EpochMs | null, RefetchRefusal>> {
  switch (need.kind) {
    case 'game': {
      return refetchGame(tx, need);
    }
    case 'season': {
      return ok(await enqueueAll(tx, seasonNeeds(need.season, need.priority)));
    }
    case 'history': {
      return refetchHistory(tx, need);
    }
  }
}

/**
 * Forces the refetch of one game, one season or a player's whole history at the level of
 * its need (STA-44, STA-40): each read sends no stored version and reads consolidated games
 * again, consuming quota, and every difference is traced as a manual refetch (STA-34). A
 * whole season is the primitive of a source replacement (CL-TRV-14, CL-STA-23). Gives the
 * earliest next attempt of its units, null for a history with no season to read. The
 * transaction that queues the units, a savepoint of the caller's when it passes its own,
 * writes the owner's request in the activity journal (TRV-41): one entry a request, even
 * when its units were pending already, and none when nothing is queued.
 */
export async function requestRefetch(
  db: Database | Transaction,
  need: RefetchNeed,
): Promise<Result<EpochMs | null, RefetchRefusal>> {
  return db.transaction(async (tx) => {
    const queued = await queueRefetch(tx, need);
    if (queued.ok && queued.value !== null) {
      await record(tx, { messageKey: 'statistics_refetch_requested' });
    }
    return queued;
  });
}
