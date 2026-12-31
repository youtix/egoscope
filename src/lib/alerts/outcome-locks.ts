// The locks that the later changes of a sheet's outcomes take before they are compared
// again and stored (outcome-changes.ts), in the order of every transaction on the rows of a
// followed player.
import 'server-only';

import { eq } from 'drizzle-orm';

import { alertSheets } from '@/lib/db';
import { lockPlayer } from '@/lib/players';

import type { Transaction } from '@/lib/db';

/**
 * Locks the row of the sheet's player, then the sheet's, until the caller's transaction `tx`
 * ends (ALE-27): the player first, as every transaction on several rows of a player does, so
 * that a run and a decision of the owner wait for each other on that row and cannot
 * deadlock on the sheet. A sheet or a player who is gone locks nothing and is no error: what
 * the caller reads next, under these locks, no longer holds them.
 */
export async function lockSheet(
  tx: Transaction,
  { sheetId, playerId }: Readonly<{ sheetId: number; playerId: string }>,
): Promise<void> {
  await lockPlayer(tx, playerId, 'no key update');
  await tx
    .select({ id: alertSheets.id })
    .from(alertSheets)
    .where(eq(alertSheets.id, sheetId))
    .for('update');
}
