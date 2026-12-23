// The player of a new backtest request, judged under a share lock of his row (JOU-19,
// BKT-14, CL-JOU-05): a withdrawal changes his status under a row lock and then cancels
// the request to do that it finds, so a creator that read his status without a lock could
// insert its request after that cancellation found nothing.
import 'server-only';

import { asc, inArray } from 'drizzle-orm';

import { followedPlayers, isUuid } from '@/lib/db';
import { firstNbaGame } from '@/lib/games';
import { get as getPlayer, statusGates } from '@/lib/players';
import { err, ok } from '@/lib/result';

import type { NewRequest } from './request-write';
import type { Transaction } from '@/lib/db';
import type { PlayerStatus } from '@/lib/players';
import type { Result } from '@/lib/result';

/** Orders the identifiers by their code units, as Postgres orders uuids. */
function byCodeUnits(left: string, right: string): number {
  return left < right ? -1 : 1;
}

/**
 * Locks the rows of the players named `playerIds` `FOR SHARE` until the caller's
 * transaction ends, and answers each locked player's status, read under the lock (JOU-19,
 * BKT-14, BKT-01, CL-JOU-05): each creator of a request to do that the owner starts calls it
 * before it judges a player's status, and the routing of a detected event will, with its
 * first caller. In PostgreSQL's conflict table of row-level locks, `FOR SHARE`
 * conflicts with the `FOR NO KEY UPDATE` that a withdrawal's update of the status takes
 * and with a `FOR UPDATE`, which `FOR KEY SHARE` would not: a withdrawal that comes later
 * waits for the creator's commit, then cancels the request it made; a creator that comes
 * later waits for the withdrawal's commit, then reads the player withdrawn. The lock
 * order of a creation is the player's row, then the reference counter, then the request's
 * insert; the rows of several players are locked in ascending id, so that two creators
 * take them in one order. A malformed identifier, or one that names no player, is absent
 * from the answer; with none left, no statement is sent.
 */
export async function lockPlayers(
  tx: Transaction,
  playerIds: readonly string[],
): Promise<ReadonlyMap<string, PlayerStatus>> {
  // A followed player's id is a random uuid, which Postgres refuses to compare with other text.
  const ids = [...new Set(playerIds)].filter((id) => isUuid(id)).toSorted(byCodeUnits);
  if (ids.length === 0) {
    return new Map();
  }
  const rows = await tx
    .select({ id: followedPlayers.id, status: followedPlayers.status })
    .from(followedPlayers)
    .where(inArray(followedPlayers.id, ids))
    .orderBy(asc(followedPlayers.id))
    .for('share');
  return new Map(rows.map((row) => [row.id, row.status]));
}

/**
 * The player as his prompt names him, read once his row is locked by `lockPlayers`, or
 * why no request can be made for him: he is unknown, or withdrawn (JOU-19, BKT-14, BKT-01,
 * CL-JOU-05).
 */
export async function requestablePlayer(
  tx: Transaction,
  playerId: string,
): Promise<Result<NewRequest['player'], 'player_not_found' | 'player_withdrawn'>> {
  await lockPlayers(tx, [playerId]);
  const player = await getPlayer(tx, playerId);
  if (player === null) {
    return err('player_not_found');
  }
  if (!statusGates(player.status).manualBacktestRequests) {
    return err('player_withdrawn');
  }
  const firstGame = await firstNbaGame(tx, playerId);
  return ok({
    id: playerId,
    displayName: player.displayName,
    firstNbaGameOn: firstGame?.firstNbaGameOn ?? null,
  });
}
