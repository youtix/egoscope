// The withdrawal of an event (DSN-26 to DSN-29, sensitive-data.md section 2.1): the two
// reaction lists of the module map (section 1.10), the Telegram step that runs before the
// erasure, outside its transaction, and the erasure in one transaction, started again at
// the Telegram step when the notifications eraser finds a sent message that the step did
// not read (CL-TEL-09). Each operation has an internal form that takes the lists, which
// the tests drive; the public one passes the lists of this build.
import 'server-only';

import { is, TransactionRollbackError } from 'drizzle-orm';

import { isLotActive } from '@/lib/navigation';
import { err, ok } from '@/lib/result';

import { eraseWithScope } from './erase-scope';

import type { EventEraser, ScopeRefusal, ScopeRun, ScopeVariant } from './erase-scope';
import type { Database, NoLongerExists, Transaction } from '@/lib/db';
import type { Err, Result } from '@/lib/result';
import type { EpochMs } from '@/lib/time';

/**
 * A sent Telegram message about the event, single message, digest or catch-up, as the
 * committed step reads it (notifications.md section 1.8, CL-TEL-09): its
 * `notification_messages` row, which the notifications eraser compares, the chat and
 * Telegram identifiers that its deletion needs, and what the result screen lists.
 */
export type SentMessage = Readonly<{
  messageId: number;
  chatId: number;
  telegramMessageId: number;
  sentAt: EpochMs;
  isDigest: boolean;
}>;

/** A message that Telegram refused to delete or could not be reached for (CL-DSN-13, CL-TEL-09). */
export type MessageLeft = Readonly<{ sentAt: EpochMs; isDigest: boolean }>;

/**
 * What the deletion requests gave, which the result screen shows from memory and nothing
 * stores: how many messages went, and those that stay in the chat (CL-DSN-13, CL-TEL-09).
 */
export type DeletionOutcome = Readonly<{
  deletedCount: number;
  refused: readonly MessageLeft[];
  unreachable: readonly MessageLeft[];
}>;

/**
 * The first step of an entry of the Telegram deletions list, which the withdrawal commits
 * in a transaction `tx` of its own: abandons the unsent messages about event `eventId` and
 * reads the sent ones (sensitive-data.md section 2.1, step 2; CL-TEL-09).
 */
export type CommittedTelegramStep = (
  tx: Transaction,
  eventId: number,
) => Promise<readonly SentMessage[]>;

/**
 * The second step of an entry of the Telegram deletions list, outside any transaction:
 * asks Telegram once to delete each of the `sent` messages, whatever its age, and gives
 * the answers (sensitive-data.md section 2.1, step 3; CL-TEL-09).
 */
export type TelegramDeletionStep = (
  db: Database,
  sent: readonly SentMessage[],
) => Promise<DeletionOutcome>;

/** An entry of the Telegram deletions list (module map section 1.10): its two steps. */
export type TelegramDeletion = Readonly<{
  discardPending: CommittedTelegramStep;
  deleteSent: TelegramDeletionStep;
}>;

/**
 * What the Telegram step gave: the identifiers of the sent messages that its committed
 * step read, which the erasure's notifications eraser compares, and the deletion outcome.
 */
export type SentMessagesDeleted = Readonly<{
  sentMessageIds: readonly number[];
  outcome: DeletionOutcome;
}>;

/** The two reaction lists that a withdrawal runs (module map section 1.10). */
export type WithdrawalLists = Readonly<{
  eventErasers: readonly EventEraser[];
  telegramDeletions: readonly TelegramDeletion[];
}>;

// The event erasers (module map section 1.10), run in the erasure's transaction before the
// Lot 1 erasers, in this order. Each Lot 2 area's eraser task fills its slot with one
// import and one entry, with the test that proves it (CL-DSN-16).
const LOT2_EVENT_ERASERS: readonly EventEraser[] = [
  // notifications
  // alerts
  // tracking
  // detection
];

// The Telegram deletions (module map section 1.10), run before the erasure's transaction.
// The notifications task fills its slot with one import and one entry.
const LOT2_TELEGRAM_DELETIONS: readonly TelegramDeletion[] = [
  // notifications
];

/** What a Telegram step with no entry gives: no message read, none deleted (CL-TEL-09). */
export const NOTHING_DELETED: SentMessagesDeleted = {
  sentMessageIds: [],
  outcome: { deletedCount: 0, refused: [], unreachable: [] },
};

/** The lists of this build: empty while Lot 2 is not active (module map section 1.10). */
function reactionLists(): WithdrawalLists {
  return isLotActive(2)
    ? { eventErasers: LOT2_EVENT_ERASERS, telegramDeletions: LOT2_TELEGRAM_DELETIONS }
    : { eventErasers: [], telegramDeletions: [] };
}

/** `deleted` with the messages `sent` of one more entry and the outcome of their deletion (CL-TEL-09). */
export function addDeleted(
  deleted: SentMessagesDeleted,
  sent: readonly SentMessage[],
  outcome: DeletionOutcome,
): SentMessagesDeleted {
  return {
    sentMessageIds: [...deleted.sentMessageIds, ...sent.map(({ messageId }) => messageId)],
    outcome: {
      deletedCount: deleted.outcome.deletedCount + outcome.deletedCount,
      refused: [...deleted.outcome.refused, ...outcome.refused],
      unreachable: [...deleted.outcome.unreachable, ...outcome.unreachable],
    },
  };
}

/**
 * The internal form of `deleteSentMessagesAbout`, over the Telegram deletions `deletions`:
 * for each, its committed step in a transaction of its own, then its deletion step
 * (sensitive-data.md section 2.1, steps 2 and 3; CL-TEL-09).
 */
export async function deleteSentMessagesWith(
  db: Database,
  eventId: number,
  deletions: readonly TelegramDeletion[],
): Promise<SentMessagesDeleted> {
  let deleted = NOTHING_DELETED;
  for (const { discardPending, deleteSent } of deletions) {
    const sent = await db.transaction(async (tx) => discardPending(tx, eventId));
    deleted = addDeleted(deleted, sent, await deleteSent(db, sent));
  }
  return deleted;
}

/**
 * The erasure of a withdrawal in one transaction of `db`, rolled back whole when it
 * refuses (CL-DSN-16): `eraseWithScope` leaves the rollback to its caller.
 */
async function eraseWithdrawn(
  db: Database,
  eventId: number,
  run: ScopeRun,
): Promise<Result<undefined, ScopeRefusal>> {
  let refusal: Err<ScopeRefusal> | undefined;
  try {
    return await db.transaction(async (tx) => {
      const erased = await eraseWithScope(tx, eventId, run);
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

/**
 * The internal form of `withdrawEvent`, over the reaction lists `lists`: the Telegram
 * step, then the erasure, both again while the erasure finds a sent message that the step
 * did not read, which ends since each fact gives at most one message (TEL-17, CL-TEL-09).
 */
export async function withdrawWith(
  db: Database,
  eventId: number,
  lists: WithdrawalLists,
): Promise<Result<DeletionOutcome, NoLongerExists>> {
  for (;;) {
    const deleted = await deleteSentMessagesWith(db, eventId, lists.telegramDeletions);
    const erased = await eraseWithdrawn(db, eventId, {
      variant: { kind: 'withdrawal', sentMessageIds: deleted.sentMessageIds },
      erasers: lists.eventErasers,
    });
    if (erased.ok) {
      return ok(deleted.outcome);
    }
    if (erased.error.kind === 'no_longer_exists') {
      return err(erased.error);
    }
  }
}

/**
 * Withdraws the event `eventId`, of any origin, at any time, on the owner's confirmation
 * alone: an erasure that leaves no state and no tally exit, unlike a dismissal, a deletion
 * or an exclusion (DSN-26, CL-DSN-09). First, outside any transaction, the Telegram
 * deletions list abandons the unsent messages about the event and asks Telegram to delete
 * the sent ones (CL-TEL-09); then one transaction runs the event erasers list and the Lot 1
 * erasers, records the fingerprint, grows the withdrawn-events counter, journals "an event
 * was withdrawn" and records the full recalculation, which it never runs (DSN-27, DSN-29,
 * CL-DSN-16, CL-DSN-22, CL-TRV-10; sensitive-data.md section 2.1). A refused erasure writes
 * nothing; one whose notifications eraser finds a sent message that the Telegram step did
 * not read starts again at that step. An event that is gone is refused, and nothing
 * changes. Gives the deletion outcome for the result screen, which nothing stores: none
 * while Lot 2 is not active.
 */
export async function withdrawEvent(
  db: Database,
  eventId: number,
): Promise<Result<DeletionOutcome, NoLongerExists>> {
  return withdrawWith(db, eventId, reactionLists());
}

/**
 * The Telegram step alone of the erasure of event `eventId`, for a route that erases it in
 * a transaction of its own, by requalification or split (module map sections 1.7 and
 * 1.10; CL-TEL-09): the Telegram deletions list, each entry's committed step then its
 * deletion requests, outside any transaction. Gives the identifiers of the sent messages
 * that the committed steps read, which the route passes to `eraseEventWithScope`, and the
 * deletion outcome for its screen: nothing while Lot 2 is not active.
 */
export async function deleteSentMessagesAbout(
  db: Database,
  eventId: number,
): Promise<SentMessagesDeleted> {
  return deleteSentMessagesWith(db, eventId, reactionLists().telegramDeletions);
}

/**
 * Erases the event `eventId` with a withdrawal's scope and no fingerprint, in the
 * caller's transaction `tx`, for a player-data deletion, an erasure by requalification or
 * split, or a restore's re-application (`variant`; DSN-27, JOU-24, CL-TAX-09, CL-TRV-06;
 * sensitive-data.md section 2.1), with the event erasers list of this build and no
 * Telegram request: its caller ran its own Telegram step first, but for a restore. A
 * refusal, an event that is gone or a sent message that the caller's step did not read,
 * leaves the caller to roll `tx` back, and in the second case to start again at its
 * committed step (CL-TEL-09). A caller that erases several events in one transaction locks
 * all their event rows, in ascending id, before it erases the first: this erasure locks a
 * case row, and a case row held while waiting for an event row would deadlock with a
 * one-event erasure of the same case (sensitive-data.md section 2.1, lock order).
 */
export async function eraseEventWithScope(
  tx: Transaction,
  eventId: number,
  variant: ScopeVariant,
): Promise<Result<undefined, ScopeRefusal>> {
  return eraseWithScope(tx, eventId, { variant, erasers: reactionLists().eventErasers });
}
