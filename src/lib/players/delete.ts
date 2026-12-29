import 'server-only';

import { and, eq } from 'drizzle-orm';

import { followedPlayers, isUuid } from '@/lib/db';
import { err, ok } from '@/lib/result';

import { get } from './queries';
import { staleRefusal } from './status';

import type { PlayerStatus } from './queries';
import type { StaleRefusal } from './status';
import type { NoLongerExists, Transaction } from '@/lib/db';
import type { Result } from '@/lib/result';

/** The deletion of an active or paused player's data, refused: withdraw him first (JOU-24, CA-JOU-15). */
export type NotWithdrawn = Readonly<{
  kind: 'not_withdrawn';
  status: PlayerStatus;
  wayOut: 'withdraw_player';
}>;

/** Why the deletion of a player's rows is refused. */
export type DeleteRowsRefusal = NotWithdrawn | StaleRefusal;

/**
 * Deletes the `followed_players` row of the withdrawn player `playerId` in the caller's
 * transaction `tx`, whose cascades remove his variants, status and team histories, mappings
 * and candidates and the other rows that hang on him (JOU-24, CL-JOU-06): the last step of
 * `withdrawal.deletePlayerData`, which erases every event of his first; while one remains,
 * its restrict key makes the delete fail. Refused, in this order, for a player gone
 * (CL-IHM-19), for an active or paused player, with the invitation to withdraw him first
 * (CA-JOU-15), and when the screen showed an older version (CL-IHM-18). The deletion's
 * journal entry is the caller's, without his name.
 */
export async function deleteRows(
  tx: Transaction,
  playerId: string,
  expectedVersion: number,
): Promise<Result<undefined, DeleteRowsRefusal>> {
  // A malformed identifier names no player, and would make Postgres throw.
  if (!isUuid(playerId)) {
    return err(staleRefusal(null));
  }
  // One statement decides and deletes; a refusal then reads why: gone, his status, his version.
  const deleted = await tx
    .delete(followedPlayers)
    .where(
      and(
        eq(followedPlayers.id, playerId),
        eq(followedPlayers.rowVersion, expectedVersion),
        eq(followedPlayers.status, 'withdrawn'),
      ),
    )
    .returning({ id: followedPlayers.id });
  if (deleted.length > 0) {
    return ok(undefined);
  }
  const player = await get(tx, playerId);
  return err(
    player === null || player.status === 'withdrawn'
      ? staleRefusal(player)
      : { kind: 'not_withdrawn', status: player.status, wayOut: 'withdraw_player' },
  );
}

/**
 * Deletes the `followed_players` row of `playerId` in the caller's transaction `tx`,
 * whatever his status and his version, with the cascades of `deleteRows`. It judges
 * nothing: a restore brings a deleted player back as the backup held him, active or paused
 * as well as withdrawn. So only the re-application of the withdrawal ledger after a restore
 * may call it, once every event of his is erased; while one remains, its restrict key makes
 * the delete fail. The owner's deletion goes through `deleteRows` (CL-TRV-06, JOU-24). Its
 * one refusal is for a player gone.
 */
export async function deleteRestoredRows(
  tx: Transaction,
  playerId: string,
): Promise<Result<undefined, NoLongerExists>> {
  // A malformed identifier names no player, and would make Postgres throw.
  const deleted = isUuid(playerId)
    ? await tx
        .delete(followedPlayers)
        .where(eq(followedPlayers.id, playerId))
        .returning({ id: followedPlayers.id })
    : [];
  return deleted.length > 0 ? ok(undefined) : err({ kind: 'no_longer_exists' });
}
