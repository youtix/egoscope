// The settlement of an event to review by the owner's choice: the taxonomy operation of the
// choice and, for an event that fits no type, its erasure, in one transaction (module map
// §1.7, "Erase an event while requalifying or distributing").

import { transaction } from '@/lib/db';
import { err, ok } from '@/lib/result';
import { distributeEvent, requalifyEvent } from '@/lib/taxonomy';
import { eraseEventWithScope } from '@/lib/withdrawal';

import type { ReviewRequest } from './schema';
import type { DatabaseError, Transaction } from '@/lib/db';
import type { Result } from '@/lib/result';
import type { ReviewOutcome, ReviewRefusal } from '@/lib/taxonomy';
import type { ScopeRefusal } from '@/lib/withdrawal';

/** The event that a choice settles, at the version that the owner saw (CL-IHM-18). */
type EventAtVersion = Readonly<{ eventId: number; expectedVersion: number }>;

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
 * Settles the event of `target` by `request` in one transaction, all or nothing (module map
 * §1.7, "Erase an event while requalifying or distributing"; TAX-25, TAX-26, TAX-29,
 * CL-TAX-09): the taxonomy operation records the choice and its count on the version; when
 * it finds the event fitting no type, the erasure with a withdrawal's scope, no fingerprint
 * and no counter, follows in the same transaction, whose refusal rolls the choice back.
 * In Lot 1 no message was sent about the event, so the erasure reads none.
 */
export async function settled(
  target: EventAtVersion,
  request: ReviewRequest,
): Promise<Result<ReviewOutcome, ReviewRefusal | ScopeRefusal | DatabaseError>> {
  return transaction<ReviewOutcome, ReviewRefusal | ScopeRefusal>(async (tx) => {
    const outcome = await chosen(tx, target, request);
    if (!outcome.ok || outcome.value.kind === 'settled') {
      return outcome;
    }
    const { cause } = outcome.value;
    const erased = await eraseEventWithScope(tx, target.eventId, {
      kind: cause,
      sentMessageIds: [],
    });
    return erased.ok ? ok(outcome.value) : err(erased.error);
  });
}
