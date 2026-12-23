'use server';

import { redirect } from 'next/navigation';
import { z } from 'zod';

import { requireSession } from '@/lib/auth';
import { getDb } from '@/lib/db';
import { getEvent } from '@/lib/events';
import { deleteHistorical } from '@/lib/imports';
import { paths } from '@/lib/navigation';
import { changedElsewhere, err, toActionState } from '@/lib/result';
import { requestRun } from '@/lib/scheduler';
import { registry } from '@/lib/tasks';
import { definition, formatCount, sentence, valueLabel } from '@/lib/wording';

import { DETAIL_FIELD, REASON_FIELD } from './historical-block-fields';

import type { Database } from '@/lib/db';
import type { DeletionRefusal, ErasedEvent, HistoricalEvent } from '@/lib/events';
import type {
  ActionMessages,
  ActionState,
  ChangedElsewhere,
  FailureMessage,
  Result,
} from '@/lib/result';
import type { Route } from 'next';

/** The event that the form deletes, and the version of it that the page showed (CL-IHM-18). */
export type DeletionTarget = Readonly<{ eventId: number; expectedVersion: number }>;

/**
 * The event as it now stands, which the "changed elsewhere" notice shows in plain values,
 * and its version, which the next attempt sends (CL-IHM-18).
 */
type CurrentEvent = Readonly<{
  version: number;
  facts: readonly (readonly [term: string, details: string])[];
}>;

/** What the deletion form shows after an attempt; a deletion that succeeds leaves the page. */
export type DeletionState = ActionState<CurrentEvent>;

/** A refusal of the deletion other than "changed elsewhere", or a server that cannot answer. */
type Refusal =
  Exclude<DeletionRefusal, ChangedElsewhere<unknown>> | Readonly<{ kind: 'unavailable' }>;

// The target that the page bound to the form: an `events` identifier and a row version.
const TARGET = z.object({
  eventId: z.number().int().positive(),
  expectedVersion: z.number().int(),
});
// A field left empty, or absent as an unchosen reason is, reads as an empty text.
const FIELDS = z.object({ reason: z.string().catch(''), detail: z.string().catch('') });

/** A rule of the wording that the precision breaks. */
type Breach = Extract<DeletionRefusal, { kind: 'invalid_detail' }>['breaches'][number];

const NO_LONGER_EXISTS: Refusal = { kind: 'no_longer_exists' };
const NOT_HISTORICAL: Refusal = { kind: 'not_historical' };
const UNAVAILABLE: Refusal = { kind: 'unavailable' };

/** What a refusal of the precision says, one sentence per broken rule (DSN-20, DSN-21). */
function breachSentence(breach: Breach): string {
  return breach.kind === 'too_long'
    ? sentence('imports.deletionDetailTooLong', {
        length: formatCount(breach.length),
        max: formatCount(breach.maxLength),
      })
    : sentence('imports.deletionDetailQuotationMark', { character: breach.character });
}

/** The answer to a refusal: the field it concerns, or a message on the whole form. */
function refusalMessage(refusal: Refusal): FailureMessage {
  switch (refusal.kind) {
    case 'invalid_reason': {
      const message = sentence('imports.deletionReasonMissing');
      return { message, fieldErrors: { [REASON_FIELD]: [message] } };
    }
    case 'detail_required': {
      const message = sentence('imports.deletionDetailMissing');
      return { message, fieldErrors: { [DETAIL_FIELD]: [message] } };
    }
    case 'invalid_detail': {
      const messages = refusal.breaches.map((breach) => breachSentence(breach));
      return { message: messages.join(' '), fieldErrors: { [DETAIL_FIELD]: messages } };
    }
    case 'not_historical': {
      return { message: sentence('imports.eventNotHistorical') };
    }
    case 'no_longer_exists': {
      return { message: sentence('imports.eventGone') };
    }
    case 'unavailable': {
      return { message: sentence('imports.deletionUnavailable') };
    }
  }
}

const MESSAGES: ActionMessages<Refusal> = {
  succeeded: sentence('imports.eventDeleted'),
  changedElsewhere: sentence('interface.changedElsewhereMessage'),
  failed: refusalMessage,
};

/** The plain values of the event as it now stands, for the notice (CL-IHM-18). */
function currentOf(event: HistoricalEvent): CurrentEvent {
  return {
    version: event.rowVersion,
    facts: [
      [sentence('interface.description'), event.description],
      [
        definition('researchConfidence').label,
        valueLabel('ResearchConfidence', event.researchConfidence),
      ],
      [definition('precedence').label, valueLabel('Precedence', event.precedence)],
    ],
  };
}

/**
 * The refusal of a deletion as the form shows it: a stale version comes with the event read
 * again once the transaction is over, since the row it carries holds no sources; an event
 * that went meanwhile no longer exists, and one of another origin, which `deleteHistorical`
 * judges after the version, is not historical.
 */
async function shownRefusal(
  db: Database,
  refusal: DeletionRefusal,
): Promise<Result<ErasedEvent, Refusal | ChangedElsewhere<CurrentEvent>>> {
  if (refusal.kind !== 'changed_elsewhere') {
    return err(refusal);
  }
  const event = await getEvent(db, refusal.current.id);
  if (event === null) {
    return err(NO_LONGER_EXISTS);
  }
  return err(event.origin === 'historical' ? changedElsewhere(currentOf(event)) : NOT_HISTORICAL);
}

/**
 * Deletes the target with the reason and the precision of the form, in one transaction
 * (IMP-33): the deletion, the erasure of the case it empties, its journal entry and the
 * recalculation it records are committed together or not at all, and that recalculation
 * starts only once the transaction has committed (CL-SEN-16).
 */
async function deleted(
  db: Database,
  { eventId, expectedVersion }: DeletionTarget,
  formData: FormData,
): Promise<Result<ErasedEvent, DeletionRefusal>> {
  const { reason, detail } = FIELDS.parse({
    reason: formData.get(REASON_FIELD),
    detail: formData.get(DETAIL_FIELD),
  });
  return db.transaction(async (tx) =>
    deleteHistorical(tx, eventId, { reason, detail, expectedVersion }),
  );
}

/**
 * Deletes a historical event by the owner's hand, from the historical block of its page
 * (IMP-33, CA-IMP-20): for an open session only (TRV-58), with a reason of the closed list
 * and, for `other`, a short precision, if the event is still at the version that the page
 * showed (CL-IHM-18). The deletion, the erasure of the case it empties, its journal entry
 * and the recalculation it records are one transaction (`imports.deleteHistorical`); once
 * it is committed, the recalculation starts in the same request whatever the run request
 * answers (CL-SEN-16), and the owner goes to the player's page. A refusal keeps the form and
 * its input, with what to put right, or the event as it now stands, and starts nothing.
 */
export async function deleteHistoricalEvent(
  target: DeletionTarget,
  _previous: DeletionState,
  formData: FormData,
): Promise<DeletionState> {
  const parsed = TARGET.safeParse(target);
  if (!parsed.success) {
    return toActionState(err(NO_LONGER_EXISTS), MESSAGES);
  }
  const session = await requireSession(paths.event(parsed.data.eventId));
  if (!session.ok) {
    return 'redirect' in session.error
      ? // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- auth writes the target, a login or choose-password address, as a string, as screen-guard.ts reads it, so typed routes cannot check it
        redirect(session.error.redirect as Route)
      : toActionState(err(UNAVAILABLE), MESSAGES);
  }
  const database = await getDb();
  if (!database.ok) {
    return toActionState(err(UNAVAILABLE), MESSAGES);
  }
  const { db } = database;
  const result = await deleted(db, parsed.data, formData);
  if (result.ok) {
    await requestRun(db, registry(), 'recalculation');
    redirect(paths.player(result.value.playerId));
  }
  return toActionState(await shownRefusal(db, result.error), MESSAGES);
}
