// The lock of the rows of followed players, of one or of several, each taken with the
// strength that its caller's writes need.
import 'server-only';

import { asc, eq, inArray } from 'drizzle-orm';

import { followedPlayers, isUuid } from '@/lib/db';

import { get } from './queries';

import type { PlayerDetail } from './queries';
import type { Transaction } from '@/lib/db';

/**
 * The strength of a lock of a followed player's row, written in the statement as Postgres
 * words it (`for update`, `for no key update`, `for share`):
 *
 * - `'update'` to change the player's status or to delete the player. It also blocks the key
 *   check of every insert that references the player.
 * - `'no key update'` for any other write to the player's rows, such as a decision of the
 *   owner on an event, the placement of an alert sheet, or the classification pass, which
 *   places the sheet in the same transaction. It leaves those inserts alone, so that it
 *   cannot deadlock with a recalculation or a fetch that inserts such a row while it holds a
 *   lock that the caller needs. It still waits for every holder of a stronger lock than a key
 *   share: another decision, a status change, the deletion of the player, the save of an
 *   import, a new backtest request.
 * - `'share'` for a transaction that only needs the player to stay as they are while it
 *   writes other rows, and that takes no stronger lock on them later: the creation of a
 *   request, the intake of the dispatch. Two of them do not wait for each other. Never for a
 *   change that is judged under the lock: two such changes would both pass the judgment,
 *   then deadlock on their writes.
 */
export type PlayerLockStrength = 'update' | 'no key update' | 'share';

/**
 * Locks the row of the player `playerId` with `strength` until the caller's transaction `tx`
 * ends, then reads the player in a second step and returns them as `get` does, so that two
 * changes at once answer as if one had run after the other (CL-IHM-18). Null for a player
 * who is gone, and for a malformed identifier (CL-IHM-19).
 *
 * The rule that this lock and `lockPlayers` serve:
 *
 * - A transaction that locks, or names in a row that it writes, two or more rows of a
 *   followed player (event, article part, case, tracked case, alert sheet, request) takes
 *   the row of each player concerned first, in ascending identifier, and never asks later
 *   for a stronger lock on that row.
 * - A transaction that locks an event or an article part of the player and also needs the
 *   player's row takes the player's row first: two transactions that both follow this order
 *   wait for each other on that row and cannot deadlock on an event.
 * - The function cannot check that no stronger lock is asked for later: that is the caller's
 *   duty. A caller that will need the stronger lock takes it from the start.
 * - What is read before the lock can be out of date: a caller that judges a player, an event
 *   or a case reads it after the lock.
 * - Several players are locked by one call of `lockPlayers`. A caller that needs each of
 *   them read calls `lockPlayer` for each, in ascending identifier.
 */
export async function lockPlayer(
  tx: Transaction,
  playerId: string,
  strength: PlayerLockStrength,
): Promise<PlayerDetail | null> {
  // A malformed identifier names no player, and would make Postgres throw.
  if (!isUuid(playerId)) {
    return null;
  }
  await tx
    .select({ id: followedPlayers.id })
    .from(followedPlayers)
    .where(eq(followedPlayers.id, playerId))
    .for(strength);
  return get(tx, playerId);
}

/**
 * Locks the rows of the players `playerIds` with `strength` until the caller's transaction
 * `tx` ends, in ONE statement that takes them in ascending identifier, whatever the order and
 * the repeats of what it is given, and answers the identifiers of the rows it locked, in that
 * order. The rule of `lockPlayer` applies. It reads nothing else: a caller that needs a
 * player's state reads it afterwards, under the lock. An identifier that no row has, or a
 * malformed one, is absent from the answer and is no error: the player was deleted meanwhile,
 * and the caller decides what that means. With no well-formed identifier left, it sends no
 * statement and answers an empty set. The identifiers are answered as the database writes
 * them, in lowercase.
 */
export async function lockPlayers(
  tx: Transaction,
  playerIds: readonly string[],
  strength: PlayerLockStrength,
): Promise<ReadonlySet<string>> {
  // A followed player's id is a random uuid, which Postgres refuses to compare with other text.
  const ids = [...new Set(playerIds)].filter((id) => isUuid(id));
  if (ids.length === 0) {
    return new Set();
  }
  const rows = await tx
    .select({ id: followedPlayers.id })
    .from(followedPlayers)
    .where(inArray(followedPlayers.id, ids))
    .orderBy(asc(followedPlayers.id))
    .for(strength);
  return new Set(rows.map((row) => row.id));
}
