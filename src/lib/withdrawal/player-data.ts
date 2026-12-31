// The deletion of a withdrawn player's data (JOU-24, CL-JOU-06, sensitive-data.md section
// 2.2): the two reaction lists of the module map (section 1.10), the Telegram step that
// runs before the erasure, outside its transaction, and the erasure in one transaction,
// started again at the Telegram step when an eraser finds a sent message that the step
// did not read (CL-TEL-09). The deletion has an internal form that takes the lists, which
// the tests drive; the steps of the erasure itself are in `erase-player.ts`.
import 'server-only';

import { is, TransactionRollbackError } from 'drizzle-orm';

import { isLotActive } from '@/lib/navigation';
import { get } from '@/lib/players';
import { err, ok } from '@/lib/result';

import { erasePlayerWith, judgeDeletion } from './erase-player';
import { addDeleted, eraseEventWithScope, NOTHING_DELETED } from './withdraw';

import type {
  EventErasure,
  PlayerEraser,
  PlayerErasureRefusal,
  PlayerErasureRun,
  PlayerErasureVariant,
} from './erase-player';
import type { DeletionOutcome, SentMessage, TelegramDeletionStep } from './event-lists';
import type { SentMessagesDeleted } from './withdraw';
import type { Database, Transaction } from '@/lib/db';
import type { DeleteRowsRefusal } from '@/lib/players';
import type { Err, Result } from '@/lib/result';

/**
 * The first step of an entry of the player's Telegram deletions list, which the deletion
 * commits in a transaction `tx` of its own: abandons the unsent messages about player
 * `playerId` and their events, and reads the sent ones (sensitive-data.md section 2.2;
 * CL-TEL-09).
 */
export type CommittedPlayerTelegramStep = (
  tx: Transaction,
  playerId: string,
) => Promise<readonly SentMessage[]>;

/** An entry of the player's Telegram deletions list (module map section 1.10): its two steps. */
export type PlayerTelegramDeletion = Readonly<{
  discardPending: CommittedPlayerTelegramStep;
  deleteSent: TelegramDeletionStep;
}>;

/** The two reaction lists that the deletion of a player's data runs (module map section 1.10). */
type PlayerDeletionLists = Readonly<{
  playerErasers: readonly PlayerEraser[];
  telegramDeletions: readonly PlayerTelegramDeletion[];
}>;

// The two lists (module map section 1.10): the player erasers, run in the erasure's
// transaction once the player's events are erased, in this order, and the Telegram
// deletions, run before that transaction. Each Lot 2 area's task fills its slot with one
// import and one entry, with the test that proves it.
const LOT2_LISTS: PlayerDeletionLists = {
  playerErasers: [
    // notifications
    // alerts
    // tracking
    // detection
  ],
  telegramDeletions: [
    // notifications
  ],
};

/** The entries of `lists` while Lot 2 is active, and none before (module map section 1.10). */
export function listsInForce(lists: PlayerDeletionLists): PlayerDeletionLists {
  return isLotActive(2) ? lists : { playerErasers: [], telegramDeletions: [] };
}

/**
 * Erases the player `playerId` and everything that names them, in the caller's transaction
 * `tx`, as `variant` says (JOU-24, CL-JOU-06, CL-TRV-06; sensitive-data.md section 2.2),
 * with the lists of this build and no Telegram request. `player_deletion` is the owner's
 * deletion, whose caller ran the Telegram step first: it judges the player again on their
 * locked row, grows the withdrawn-events counter by the number of their events, and
 * records the deleted-player entry, the full recalculation and the journal entry.
 * `restore_reapplication` deletes again a player whom a restore brought back, at any
 * status and version: no sent message to compare, no growth of the counter, no
 * deleted-player entry, no journal entry and no job, its only refusal a player gone. A
 * refusal leaves the caller to roll `tx` back.
 */
export async function erasePlayer(
  tx: Transaction,
  playerId: string,
  variant: PlayerErasureVariant,
): Promise<Result<undefined, PlayerErasureRefusal>> {
  const { playerErasers } = listsInForce(LOT2_LISTS);
  return erasePlayerWith(tx, playerId, { variant, playerErasers, eraseEvent: eraseEventWithScope });
}

/** The Telegram step of the deletion, each entry's committed step then its requests (CL-TEL-09). */
async function deleteSentMessages(
  db: Database,
  playerId: string,
  deletions: readonly PlayerTelegramDeletion[],
): Promise<SentMessagesDeleted> {
  let deleted = NOTHING_DELETED;
  for (const { discardPending, deleteSent } of deletions) {
    const sent = await db.transaction(async (tx) => discardPending(tx, playerId));
    deleted = addDeleted(deleted, sent, await deleteSent(db, sent));
  }
  return deleted;
}

/** The erasure in one transaction of `db`, rolled back whole when it refuses (CA-JOU-16). */
async function eraseInTransaction(
  db: Database,
  playerId: string,
  run: PlayerErasureRun,
): Promise<Result<undefined, PlayerErasureRefusal>> {
  let refusal: Err<PlayerErasureRefusal> | undefined;
  try {
    return await db.transaction(async (tx) => {
      const erased = await erasePlayerWith(tx, playerId, run);
      if (!erased.ok) {
        refusal = erased;
        tx.rollback();
      }
      return erased;
    });
  } catch (error) {
    // The driver signals the rollback asked above with this error, and the refusal is the answer.
    // The error can come from another copy of drizzle-orm, so `is` knows it by its kind.
    if (refusal !== undefined && is(error, TransactionRollbackError)) {
      return refusal;
    }
    throw error;
  }
}

/** What the internal form of the deletion runs: the reaction lists and the erasure of one event. */
export type PlayerDeletionRun = PlayerDeletionLists & Readonly<{ eraseEvent: EventErasure }>;

/**
 * The internal form of `deletePlayerData`, over the lists and the erasure of one event that
 * `run` gives: judges the player, runs the Telegram step, then the erasure, all three again
 * while the erasure finds a sent message that the step did not read, which ends since each
 * fact gives at most one message (TEL-17, CL-TEL-09).
 */
export async function deletePlayerDataWith(
  db: Database,
  { playerId, expectedVersion }: Readonly<{ playerId: string; expectedVersion: number }>,
  { telegramDeletions, playerErasers, eraseEvent }: PlayerDeletionRun,
): Promise<Result<DeletionOutcome, DeleteRowsRefusal>> {
  for (;;) {
    // Before the Telegram step, so that a refused deletion discards and deletes no message.
    const judged = judgeDeletion(await get(db, playerId), expectedVersion);
    if (!judged.ok) {
      return judged;
    }
    const { sentMessageIds, outcome } = await deleteSentMessages(db, playerId, telegramDeletions);
    const erased = await eraseInTransaction(db, playerId, {
      variant: { kind: 'player_deletion', expectedVersion, sentMessageIds },
      playerErasers,
      eraseEvent,
    });
    if (erased.ok) {
      return ok(outcome);
    }
    if (erased.error.kind !== 'unread_sent_message') {
      return err(erased.error);
    }
  }
}

/**
 * Deletes all the data of the withdrawn player `playerId`, on the owner's confirmation, at
 * the version `expectedVersion` that the screen showed (JOU-24, CL-JOU-06). Refused, in
 * this order, for a player gone (CL-IHM-19), for an active or paused player, with the
 * invitation to withdraw them first, and for a stale version (CL-IHM-18): judged before
 * the Telegram step, so that a refused deletion asks Telegram nothing, and again on the
 * locked row. The Telegram step abandons the unsent messages about the player and asks
 * Telegram to delete the sent ones (CL-TEL-09); then one transaction erases the player's
 * events, cases, requests, imports, statistics, profiles and identity, grows the
 * withdrawn-events counter by the number of their events, keeps one deleted-player entry
 * (CL-JOU-24), records the full recalculation and journals the deletion without a name. An
 * erasure that finds a sent message that the step did not read starts again whole. Gives
 * the deletion outcome for the result screen, which nothing stores.
 *
 * It owns its transactions, since the Telegram step commits before the erasure begins:
 * never call it inside `transaction()`. The caller requests the recalculation's run after
 * an ok answer. Postgres may end this deletion or another operation when the two wait for
 * each other, since the deletion takes the player's row first: a recalculation unit takes
 * its job's row then the player's rows, and the deletion of a historical event or an
 * erasure that records a tally exit takes the event's row then a key lock on the player's.
 * The error is thrown, nothing is half-written, and the owner confirms again.
 */
export async function deletePlayerData(
  db: Database,
  playerId: string,
  expectedVersion: number,
): Promise<Result<DeletionOutcome, DeleteRowsRefusal>> {
  return deletePlayerDataWith(
    db,
    { playerId, expectedVersion },
    { ...listsInForce(LOT2_LISTS), eraseEvent: eraseEventWithScope },
  );
}
