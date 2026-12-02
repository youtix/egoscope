// The backtest status of many players at once (JOU-25, JOU-28, CL-JOU-14): the read that
// the list of followed players makes for the players of its page, in one query.
import 'server-only';

import { and, eq, inArray, max } from 'drizzle-orm';

import { backtestRequests, followedPlayers, imports } from '@/lib/db';
import { toEpochMs } from '@/lib/time';

import type { BacktestRequestRow } from './types';
import type { Database, Transaction } from '@/lib/db';
import type { EpochMs } from '@/lib/time';

/** A connection or the caller's transaction, to read through. */
type Reader = Database | Transaction;

/**
 * A player's backtest status (`PlayerBacktestStatus`, JOU-25, CL-JOU-14): the kind of his
 * request to do, else imported, with the instant of his last import, else never requested.
 */
export type PlayerBacktestState =
  | Readonly<{
      status:
        'never_requested' | 'request_to_do' | 'supplementary_request_to_do' | 'full_redo_to_do';
    }>
  | Readonly<{ status: 'imported'; importedAt: EpochMs }>;

/** The status that each kind of request to do gives its player (CL-JOU-14). */
function toDoStatus(
  kind: BacktestRequestRow['kind'],
): Exclude<PlayerBacktestState['status'], 'imported' | 'never_requested'> {
  switch (kind) {
    case 'initial': {
      return 'request_to_do';
    }
    case 'supplement': {
      return 'supplementary_request_to_do';
    }
    case 'full_redo': {
      return 'full_redo_to_do';
    }
  }
}

const NEVER_REQUESTED: PlayerBacktestState = { status: 'never_requested' };

/** The status of one player from his request to do and his last import, either of them missing. */
function stateOf(
  toDoKind: BacktestRequestRow['kind'] | null,
  lastImportAt: Date | null,
): PlayerBacktestState {
  if (toDoKind !== null) {
    return { status: toDoStatus(toDoKind) };
  }
  return lastImportAt === null
    ? NEVER_REQUESTED
    : { status: 'imported', importedAt: toEpochMs(lastImportAt.getTime()) };
}

/**
 * The players given, each with his backtest status (JOU-25, JOU-28, CL-JOU-14), read in
 * one query for all of them: his request to do by its kind, "request to do",
 * "supplementary request to do" or "full redo to do", since a player has one at most
 * (BKT-07); otherwise "imported" with the instant of his last saved import (IMP-31);
 * otherwise "never requested", which a player whose only requests were canceled, or a
 * player that is not followed, also gets.
 */
export async function withBacktestStatus<P extends Readonly<{ id: string }>>(
  db: Reader,
  players: readonly P[],
): Promise<readonly (P & Readonly<{ backtest: PlayerBacktestState }>)[]> {
  const rows = await db
    .select({
      playerId: followedPlayers.id,
      toDoKind: backtestRequests.kind,
      lastImportAt: max(imports.importedAt),
    })
    .from(followedPlayers)
    .leftJoin(
      backtestRequests,
      and(eq(backtestRequests.playerId, followedPlayers.id), eq(backtestRequests.status, 'to_do')),
    )
    .leftJoin(imports, eq(imports.playerId, followedPlayers.id))
    .where(
      inArray(
        followedPlayers.id,
        players.map(({ id }) => id),
      ),
    )
    .groupBy(followedPlayers.id, backtestRequests.kind);
  const states = new Map(
    rows.map(({ playerId, toDoKind, lastImportAt }) => [playerId, stateOf(toDoKind, lastImportAt)]),
  );
  return players.map((player) => ({
    ...player,
    backtest: states.get(player.id) ?? NEVER_REQUESTED,
  }));
}
