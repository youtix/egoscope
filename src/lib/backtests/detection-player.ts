// The player whose detected event asks for a backtest request (Lot 2: BKT-03, BKT-04, JOU-19,
// CL-JOU-05), judged by the status that the share lock of their row answered.
import 'server-only';

import { firstNbaGame } from '@/lib/games';
import { statusGates } from '@/lib/players';

import type { NewRequest } from './request-write';
import type { Transaction } from '@/lib/db';
import type { PlayerStatus } from '@/lib/players';

/** The player of a detected event, as the read of the event gives them. */
type EventPlayer = Readonly<{ playerId: string; displayName: string }>;

/**
 * The player as the prompt names them, with their first NBA game, while `status` lets a
 * detection ask for a request, which an active player's alone does (BKT-03, JOU-19,
 * CL-JOU-05); undefined otherwise, and when there is no status, the player's row being gone.
 * `status` is the one that `lockPlayers` answered in this transaction: judged without that
 * lock, a request could be created after a withdrawal looked for the request to do to cancel.
 */
export async function requestingPlayer(
  tx: Transaction,
  { playerId, displayName }: EventPlayer,
  status: PlayerStatus | undefined,
): Promise<NewRequest['player'] | undefined> {
  if (status === undefined || !statusGates(status).detectionBacktestRequests) {
    return undefined;
  }
  const firstGame = await firstNbaGame(tx, playerId);
  return { id: playerId, displayName, firstNbaGameOn: firstGame?.firstNbaGameOn ?? null };
}
