'use server';

import { refresh } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';

import { requireSession } from '@/lib/auth';
import { cancel, get, reduce, update } from '@/lib/backtests';
import { getDb } from '@/lib/db';
import { paths } from '@/lib/navigation';
import { changedElsewhere, err, ok, toActionState } from '@/lib/result';
import { now } from '@/lib/time';
import { formatCount, label, sentence } from '@/lib/wording';

import { REASON_FIELD, REMOVED_TYPE_FIELD_PREFIX, SEASON_FIELD } from './request-block-fields';
import { periodText } from './request-period';

import type {
  BacktestRequestRow,
  EditRefusal,
  ReasonRefusal,
  RequestDetail,
  SavedEdit,
} from '@/lib/backtests';
import type { Database, Transaction } from '@/lib/db';
import type {
  ActionMessages,
  ActionState,
  ChangedElsewhere,
  FailureMessage,
  Result,
} from '@/lib/result';
import type { Route } from 'next';

/** The request that a form edits, and the version of it that the page showed (CL-IHM-18). */
export type RequestTarget = Readonly<{ requestId: number; expectedVersion: number }>;

/**
 * The request as it now stands, which the "changed elsewhere" notice shows in plain values,
 * and its version, which the next attempt sends (CL-IHM-18).
 */
type CurrentRequest = Readonly<{
  version: number;
  facts: readonly (readonly [term: string, details: string])[];
}>;

/** What a form of the request block shows after an attempt. */
export type EditState = ActionState<CurrentRequest>;

/** A refusal of an edit other than "changed elsewhere", or a server that cannot answer. */
type Refusal = EditRefusal | ReasonRefusal | 'unavailable';

/** What an edit operation of `@/lib/backtests` answers. */
type Edited = Result<SavedEdit, Refusal | ChangedElsewhere<BacktestRequestRow>>;

// The largest identifier that the integer column of a request holds.
const MAX_REQUEST_ID = 2_147_483_647;
const TARGET = z.strictObject({
  requestId: z.int().min(1).max(MAX_REQUEST_ID),
  expectedVersion: z.int().nonnegative(),
});

/** What a refusal of the reason says, one sentence per broken rule (DSN-20, DSN-21). */
function breachSentence(breach: ReasonRefusal['breaches'][number]): string {
  return breach.kind === 'too_long'
    ? sentence('backtests.requestReasonTooLong', {
        length: formatCount(breach.length),
        max: formatCount(breach.maxLength),
      })
    : sentence('backtests.requestReasonQuotationMark', { character: breach.character });
}

/**
 * The answer to a refusal, a message on the whole form or on the field it concerns, with
 * `noTypeLeft` for an edit that would leave no type to research (CL-BKT-08, CL-BKT-09).
 */
function refusalMessage(noTypeLeft: string): (refusal: Refusal) => FailureMessage {
  return (refusal) => {
    if (typeof refusal === 'object') {
      const messages = refusal.breaches.map((breach) => breachSentence(breach));
      return { message: messages.join(' '), fieldErrors: { [REASON_FIELD]: messages } };
    }
    switch (refusal) {
      case 'request_not_found': {
        return { message: sentence('backtests.requestGone') };
      }
      case 'request_not_to_do': {
        return { message: sentence('backtests.requestNotToDo') };
      }
      case 'no_type_left': {
        return { message: noTypeLeft };
      }
      case 'season_not_offered': {
        const message = sentence('backtests.requestSeasonNotOffered');
        return { message, fieldErrors: { [SEASON_FIELD]: [message] } };
      }
      case 'unavailable': {
        return { message: sentence('backtests.requestNotSaved') };
      }
    }
  };
}

/** The messages of an edit, which says `succeeded` once saved. */
function messagesOf(succeeded: string, noTypeLeft: string): ActionMessages<Refusal> {
  return {
    succeeded,
    changedElsewhere: sentence('interface.changedElsewhereMessage'),
    failed: refusalMessage(noTypeLeft),
  };
}

const UPDATE_MESSAGES = messagesOf(
  sentence('backtests.requestUpdated'),
  sentence('backtests.updateLeavesNoType'),
);
const REDUCE_MESSAGES = messagesOf(
  sentence('backtests.requestReduced'),
  sentence('backtests.reductionLeavesNoType'),
);
// A cancellation is never refused for its types.
const CANCEL_MESSAGES = messagesOf(
  sentence('backtests.requestCanceled'),
  sentence('backtests.requestNotSaved'),
);

/** The plain values of the request as it now stands, for the notice (CL-IHM-18). */
function currentOf(request: RequestDetail): CurrentRequest {
  return {
    version: request.rowVersion,
    facts: [
      [sentence('backtests.requestStatus'), label('BacktestRequestStatus', request.status)],
      ...request.types
        .filter((type) => type.isRequested)
        .map((type) => [type.name, periodText(type.periodStartOn, type.periodEndOn)] as const),
    ],
  };
}

/**
 * The refusal of an edit as the form shows it: a stale version comes with the request read
 * again once the transaction is over, since the row it carries holds no types, or as a
 * request that no longer exists when it went meanwhile (CL-IHM-18, CL-IHM-19).
 */
async function shownRefusal(
  db: Database,
  requestId: number,
  refusal: Refusal | ChangedElsewhere<BacktestRequestRow>,
): Promise<Result<never, Refusal | ChangedElsewhere<CurrentRequest>>> {
  if (typeof refusal !== 'object' || refusal.kind !== 'changed_elsewhere') {
    return err(refusal);
  }
  const request = await get(db, requestId, now());
  return err(request === null ? 'request_not_found' : changedElsewhere(currentOf(request)));
}

/** The answer of an edit refused for `refusal`. */
function refused(refusal: Refusal, messages: ActionMessages<Refusal>): EditState {
  return toActionState<never, Refusal, CurrentRequest>(err(refusal), messages);
}

/**
 * The database for an edit of the request `requestId`, for an open session only (TRV-58):
 * a device without one goes to the login page, which comes back to the request; null when
 * the session or the database cannot be reached.
 */
async function databaseFor(requestId: number): Promise<Database | null> {
  const session = await requireSession(paths.request(requestId));
  if (!session.ok) {
    if ('redirect' in session.error) {
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- auth writes the target, a login or choose-password address, as a string, which typed routes cannot check, as the screen guard does
      redirect(session.error.redirect as Route);
    }
    return null;
  }
  const database = await getDb();
  return database.ok ? database.db : null;
}

/**
 * Runs the edit `run` of `target` in one transaction, for an open session only (TRV-58):
 * the edit, its new prompt and its journal entry are committed together or not at all.
 * Once saved, the page is rendered again, so that the prompt block shows the new prompt;
 * nothing else is recorded, no recalculation and no notification (TEL-18).
 */
async function edited(
  target: unknown,
  messages: ActionMessages<Refusal>,
  run: (tx: Transaction, edit: RequestTarget) => Promise<Edited>,
): Promise<EditState> {
  const parsed = TARGET.safeParse(target);
  if (!parsed.success) {
    return refused('request_not_found', messages);
  }
  const { requestId } = parsed.data;
  const db = await databaseFor(requestId);
  if (db === null) {
    return refused('unavailable', messages);
  }
  const result = await db.transaction(async (tx) => run(tx, parsed.data));
  if (result.ok) {
    refresh();
    return toActionState<SavedEdit, Refusal, CurrentRequest>(ok(result.value), messages);
  }
  return toActionState<never, Refusal, CurrentRequest>(
    await shownRefusal(db, requestId, result.error),
    messages,
  );
}

/** The types that the reduction form takes out of the prompt, by the names of their boxes. */
function removedTypeIds(formData: FormData): readonly string[] {
  return [...formData.keys()]
    .filter((name) => name.startsWith(REMOVED_TYPE_FIELD_PREFIX))
    .map((name) => name.slice(REMOVED_TYPE_FIELD_PREFIX.length));
}

/** The text of the field `name`, empty when it is absent. */
function textOf(formData: FormData, name: string): string {
  const value = formData.get(name);
  return typeof value === 'string' ? value : '';
}

/**
 * Updates a request to do from its page (IHM-27, BKT-15, CL-BKT-08): the research types
 * validated since its creation join it, every period ends today and the prompt is produced
 * again under the same reference, if the request is still at the version that the page
 * showed (CL-IHM-18). A refusal says what to put right, or shows the request as it now stands.
 */
export async function updateRequest(target: RequestTarget): Promise<EditState> {
  return edited(target, UPDATE_MESSAGES, async (tx, edit) => update(tx, edit));
}

/**
 * Reduces a request to do from its page (IHM-27, BKT-15, CL-BKT-09): the types whose boxes
 * are checked leave the prompt and, with a season chosen, the periods end with it; the
 * prompt is then produced again under the same reference. Refused, in the operation's
 * order, as `reduce` judges it; a refusal keeps the owner's choice.
 */
export async function reduceRequest(target: RequestTarget, formData: FormData): Promise<EditState> {
  const season = textOf(formData, SEASON_FIELD);
  const removed = removedTypeIds(formData);
  return edited(target, REDUCE_MESSAGES, async (tx, edit) =>
    reduce(tx, { ...edit, removedTypeIds: removed, ...(season !== '' && { season }) }),
  );
}

/**
 * Cancels a request to do from its page once the owner confirmed it, with his optional
 * reason (IHM-27, BKT-14); a reason that breaks the wording rules is refused with what to
 * put right, and the owner's text is kept (DSN-20, DSN-21).
 */
export async function cancelRequest(target: RequestTarget, formData: FormData): Promise<EditState> {
  const reason = textOf(formData, REASON_FIELD);
  return edited(target, CANCEL_MESSAGES, async (tx, edit) => cancel(tx, { ...edit, reason }));
}
