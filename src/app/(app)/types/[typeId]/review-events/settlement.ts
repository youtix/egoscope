// The settlement of an event to review by the owner's choice: the taxonomy operation of the
// choice and, for an event that fits no type, its erasure, in one transaction, after the
// deletion of the Telegram messages sent about it in Lot 2 (module map §1.7, "Erase an event
// while requalifying or distributing").

import { transaction } from '@/lib/db';
import { isLotActive } from '@/lib/navigation';
import { err, ok } from '@/lib/result';
import { distributeEvent, requalifyEvent } from '@/lib/taxonomy';
import { deleteSentMessagesAbout, eraseEventWithScope } from '@/lib/withdrawal';

import type { ReviewRequest } from './schema';
import type { Database, DatabaseError, Transaction } from '@/lib/db';
import type { Result } from '@/lib/result';
import type { ReviewOutcome, ReviewRefusal } from '@/lib/taxonomy';
import type { DeletionOutcome, ScopeRefusal } from '@/lib/withdrawal';

/** The event that a choice settles, at the version that the owner saw (CL-IHM-18). */
type EventAtVersion = Readonly<{ eventId: number; expectedVersion: number }>;

/**
 * A choice that is saved, with what the last Telegram step gave when one ran: in Lot 2, for a
 * choice that erased the event (CL-TEL-09).
 */
type Settlement = Readonly<{ telegram?: DeletionOutcome }>;

/** Why a choice is not saved: the taxonomy or the erasure refuses it, or there is no database. */
type SettlementRefusal = ReviewRefusal | ScopeRefusal | DatabaseError;

/** The taxonomy operation of the choice: a requalification or a distribution (TAX-25, TAX-29). */
async function chosen(
  tx: Transaction,
  { eventId, expectedVersion }: EventAtVersion,
  request: ReviewRequest,
): Promise<Result<ReviewOutcome, ReviewRefusal>> {
  return request.mark === 'to_requalify'
    ? requalifyEvent(tx, eventId, { expectedVersion, choice: request.choice })
    : distributeEvent(tx, eventId, { expectedVersion, choice: request.choice });
}

/**
 * Whether `request` erases its event (CL-TAX-09): one that does not conform (TAX-25) or
 * that fits none of the types of a split (TAX-29). Every other choice keeps it.
 */
function isErasing({ choice }: ReviewRequest): boolean {
  return choice.kind === 'non_conforming' || choice.kind === 'fits_none';
}

/**
 * Settles the event of `target` by `request` in one transaction, all or nothing (TAX-25,
 * TAX-26, TAX-29, CL-TAX-09): the taxonomy operation records the choice and its count on the
 * version; when it finds the event fitting no type, the erasure with a withdrawal's scope, no
 * fingerprint and no counter, follows in the same transaction, whose refusal rolls the choice
 * back. The erasure compares the sent messages about the event with `sentMessageIds`, those
 * that the Telegram step read (CL-TEL-09).
 */
async function settledAtOnce(
  target: EventAtVersion,
  request: ReviewRequest,
  sentMessageIds: readonly number[],
): Promise<Result<ReviewOutcome, SettlementRefusal>> {
  return transaction<ReviewOutcome, ReviewRefusal | ScopeRefusal>(async (tx) => {
    const outcome = await chosen(tx, target, request);
    if (!outcome.ok || outcome.value.kind === 'settled') {
      return outcome;
    }
    const { cause } = outcome.value;
    const erased = await eraseEventWithScope(tx, target.eventId, { kind: cause, sentMessageIds });
    return erased.ok ? ok(outcome.value) : err(erased.error);
  });
}

/**
 * Settles the event of `target` by `request` (module map §1.7, "Erase an event while
 * requalifying or distributing"; TAX-25, TAX-29). In Lot 2, a choice that erases the event
 * first runs the Telegram step on `db`, outside any transaction, then the transaction of the
 * choice, and both again while the erasure finds a sent message that the step did not read
 * (CL-TEL-09). The loop needs no bound of its own, like that of a withdrawal: each fact gives
 * at most one message (TEL-17), so it ends. Each step reads every sent message about the
 * event again, and one that Telegram no longer finds counts as deleted, so the outcome given
 * is that of the last step alone. Any other choice, and every choice in Lot 1, where no
 * message was sent, is the transaction alone, with no outcome.
 */
export async function settled(
  db: Database,
  target: EventAtVersion,
  request: ReviewRequest,
): Promise<Result<Settlement, SettlementRefusal>> {
  if (!isLotActive(2) || !isErasing(request)) {
    const result = await settledAtOnce(target, request, []);
    return result.ok ? ok({}) : result;
  }
  for (;;) {
    const { sentMessageIds, outcome } = await deleteSentMessagesAbout(db, target.eventId);
    const result = await settledAtOnce(target, request, sentMessageIds);
    if (result.ok) {
      return ok({ telegram: outcome });
    }
    if (result.error.kind !== 'unread_sent_message') {
      return result;
    }
  }
}
