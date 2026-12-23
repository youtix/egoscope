'use server';

import { refresh } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';

import { requireSession } from '@/lib/auth';
import { getDb, transaction } from '@/lib/db';
import { paths } from '@/lib/navigation';
import { getParam } from '@/lib/params';
import { changedElsewhere, err, ok, toActionState } from '@/lib/result';
import { requestRun } from '@/lib/scheduler';
import { registry } from '@/lib/tasks';
import { distributeEvent, listByStatus, requalifyEvent } from '@/lib/taxonomy';
import { eraseEventWithScope } from '@/lib/withdrawal';
import { sentence } from '@/lib/wording';

import { currentEvent, namesOf } from './review-facts';
import { CHOICE_FIELD, TARGET_FIELD } from './review-fields';
import { readReview } from './schema';

import type { CurrentEvent } from './review-facts';
import type { FormRefusal, ReviewRequest } from './schema';
import type { Database, DatabaseError, NoLongerExists, Transaction } from '@/lib/db';
import type { EventRow } from '@/lib/events';
import type {
  ActionMessages,
  ActionState,
  ChangedElsewhere,
  FailureMessage,
  Result,
} from '@/lib/result';
import type { ReviewOutcome, ReviewRefusal } from '@/lib/taxonomy';
import type { ScopeRefusal } from '@/lib/withdrawal';
import type { Route } from 'next';

/**
 * The event that a review form settles, the type whose list shows it, and the version of
 * the event that the list or the last notice showed (CL-IHM-18).
 */
export type ReviewTarget = Readonly<{ typeId: string; eventId: number; expectedVersion: number }>;

/** What a review form shows after an attempt; a choice that succeeds leaves the list. */
export type ReviewState = ActionState<CurrentEvent>;

/** Why a choice is refused, the notice of an event changed elsewhere apart. */
type Refusal =
  | FormRefusal
  | Exclude<ReviewRefusal, ChangedElsewhere<EventRow>>
  | ScopeRefusal
  | DatabaseError
  | Readonly<{ kind: 'unavailable' }>;

// The target that the list bound to the form: a type identifier, an `events` identifier
// and a row version.
const TARGET = z.object({
  typeId: z.string().min(1),
  eventId: z.number().int().positive(),
  expectedVersion: z.number().int(),
});

const NO_LONGER_EXISTS: NoLongerExists = { kind: 'no_longer_exists' };
const UNAVAILABLE: Refusal = { kind: 'unavailable' };

/** A refusal of the type that the event goes to, which the target's field shows. */
type TargetRefusal = Extract<
  Refusal,
  Readonly<{
    kind:
      | 'target_missing'
      | 'own_type'
      | 'calendar_derived_type'
      | 'not_among_split_types'
      | 'type_not_validated';
  }>
>;

// The kinds of refusal that the target's field shows.
const TARGET_REFUSALS: ReadonlySet<Refusal['kind']> = new Set([
  'target_missing',
  'own_type',
  'calendar_derived_type',
  'not_among_split_types',
  'type_not_validated',
]);

/** Whether `refusal` is one of the type that the event goes to. */
function isTargetRefusal(refusal: Refusal): refusal is TargetRefusal {
  return TARGET_REFUSALS.has(refusal.kind);
}

/** What the target's field says of a refused type (TAX-25, TAX-29, CL-TAX-20). */
function targetMessage(kind: TargetRefusal['kind']): string {
  switch (kind) {
    case 'target_missing': {
      return sentence('taxonomy.reviewTargetMissing');
    }
    case 'own_type': {
      return sentence('taxonomy.reviewOwnType');
    }
    case 'calendar_derived_type': {
      return sentence('taxonomy.reviewCalendarDerivedType');
    }
    case 'not_among_split_types': {
      return sentence('taxonomy.reviewNotAmongSplitTypes');
    }
    case 'type_not_validated': {
      return sentence('taxonomy.reviewTypeNotValidated');
    }
  }
}

/** The answer to a refusal of one field: `message` in the summary and beside `field`. */
function fieldError(field: string, message: string): FailureMessage {
  return { message, fieldErrors: { [field]: [message] } };
}

/** The answer to a refusal: the field it concerns, or a message on the whole form. */
function refusalMessage(refusal: Refusal): FailureMessage {
  if (isTargetRefusal(refusal)) {
    return fieldError(TARGET_FIELD, targetMessage(refusal.kind));
  }
  switch (refusal.kind) {
    case 'choice_missing': {
      return fieldError(CHOICE_FIELD, sentence('taxonomy.reviewChoiceMissing'));
    }
    case 'choice_unknown': {
      return fieldError(CHOICE_FIELD, sentence('taxonomy.sheetChoiceUnknown'));
    }
    case 'no_longer_exists': {
      return { message: sentence('taxonomy.reviewEventGone') };
    }
    case 'not_marked': {
      return { message: sentence('taxonomy.reviewAlreadySettled') };
    }
    case 'unread_sent_message':
    case 'database-not-configured':
    case 'unavailable': {
      return { message: sentence('taxonomy.reviewUnavailable') };
    }
  }
}

const MESSAGES: ActionMessages<Refusal> = {
  succeeded: sentence('taxonomy.reviewChoiceSaved'),
  changedElsewhere: sentence('interface.changedElsewhereMessage'),
  failed: refusalMessage,
};

/** The taxonomy operation of the choice: a requalification or a distribution (TAX-25, TAX-29). */
async function chosen(
  tx: Transaction,
  { eventId, expectedVersion }: ReviewTarget,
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
async function settled(
  target: ReviewTarget,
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

/**
 * The refusal of a choice as the form shows it: a stale version comes with the event as it
 * now stands, written as its row writes it (CL-IHM-18); any other refusal as it is.
 */
async function shownRefusal(
  db: Database,
  refusal: ReviewRefusal | ScopeRefusal | DatabaseError,
): Promise<Result<never, Refusal | ChangedElsewhere<CurrentEvent>>> {
  if (refusal.kind !== 'changed_elsewhere') {
    return err(refusal);
  }
  const [zone, groups] = await Promise.all([getParam(db, 'display.timeZone'), listByStatus(db)]);
  const current = currentEvent(refusal.current, zone, namesOf(groups));
  return err(changedElsewhere(current));
}

/**
 * The answer to a device whose session is not open (TRV-58): the login or the choice of a
 * password, whose address the auth module writes, or a failure when sessions cannot be
 * checked; null for an open session.
 */
async function refusedSession(path: string): Promise<ReviewState | null> {
  const session = await requireSession(path);
  if (session.ok) {
    return null;
  }
  return 'redirect' in session.error
    ? // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- auth writes the target, a login or choose-password address, as a string, as screen-guard.ts reads it, so typed routes cannot check it
      redirect(session.error.redirect as Route)
    : toActionState(err(UNAVAILABLE), MESSAGES);
}

/**
 * Settles `target` by `request` and answers the form: once the transaction is committed,
 * the recalculation that the choice recorded is asked to run in this request (CL-SEN-16)
 * and the list is read again, without the event; a refusal asks nothing.
 */
async function settledState(target: ReviewTarget, request: ReviewRequest): Promise<ReviewState> {
  const database = await getDb();
  if (!database.ok) {
    return toActionState(database, MESSAGES);
  }
  const result = await settled(target, request);
  if (!result.ok) {
    return toActionState(await shownRefusal(database.db, result.error), MESSAGES);
  }
  await requestRun(database.db, registry(), 'recalculation');
  refresh();
  return toActionState(result, MESSAGES);
}

/**
 * Settles an event to review by the owner's choice, from the list of its type (TAX-25,
 * TAX-26, TAX-29, CA-TAX-12): for an open session only (TRV-58), if the event is still at
 * the version that the list showed (CL-IHM-18). Conforms, reassigned or distributed keep
 * the event; does not conform and fits none erase it, with its case, in the same
 * transaction (CL-TAX-09). Once it is committed, the recalculation that the choice recorded
 * is asked to run in this request (CL-SEN-16) and the list is read again, without the
 * event. A refusal keeps the form and its input, with what to put right, or the event as it
 * now stands.
 */
export async function reviewEvent(
  target: ReviewTarget,
  _previous: ReviewState,
  formData: FormData,
): Promise<ReviewState> {
  const parsed = TARGET.safeParse(target);
  const refused = await refusedSession(
    parsed.success ? paths.eventsToReview(parsed.data.typeId) : paths.types(),
  );
  if (refused !== null) {
    return refused;
  }
  if (!parsed.success) {
    return toActionState(err(NO_LONGER_EXISTS), MESSAGES);
  }
  const request = readReview(formData);
  return request.ok ? settledState(parsed.data, request.value) : toActionState(request, MESSAGES);
}
