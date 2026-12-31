import 'server-only';

import { refresh } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';

import { requireSession } from '@/lib/auth';
import { transaction } from '@/lib/db';
import { paths } from '@/lib/navigation';
import { changedElsewhere, err, toActionState } from '@/lib/result';
import { sheetFieldLabel, sheetRefusalErrors } from '@/lib/screen-parts';
import { coverageThresholdBounds } from '@/lib/taxonomy';
import { formatCount, label, sentence, valueLabel } from '@/lib/wording';

import { COMMENT_FIELD, REASON_FIELD } from './sheet-block-fields';

import type { TextRuleBreach } from '@/lib/ai-exchange';
import type { ArticleStatusRefusal } from '@/lib/collection';
import type { DatabaseError, Transaction } from '@/lib/db';
import type {
  ActionMessages,
  ActionState,
  ChangedElsewhere,
  FailureMessage,
  Result,
} from '@/lib/result';
import type {
  EventTypeRow,
  ReactivationRefusal,
  RejectionRefusal,
  ReopeningRefusal,
  WithdrawalRefusal,
} from '@/lib/taxonomy';
import type { Route } from 'next';

/** The type that a decision form changes, and the version of it that the page showed (CL-IHM-18). */
export type DecisionTarget = Readonly<{ typeId: string; expectedVersion: number }>;

/**
 * The type as it now stands, which the "changed elsewhere" notice shows in plain values,
 * and its version, which the next attempt sends (CL-IHM-18).
 */
type CurrentSheet = Readonly<{
  version: number;
  facts: readonly (readonly [term: string, details: string])[];
}>;

/** What a decision form of the type sheet shows after an attempt. */
export type DecisionState = ActionState<CurrentSheet>;

/** A rejection whose form names no reason of the closed list (TAX-13). */
export const REASON_MISSING = { kind: 'reason_missing' } as const;

/** What the operation of a decision refuses (TAX-10, CL-IHM-18). */
type OperationRefusal =
  RejectionRefusal | ReopeningRefusal | WithdrawalRefusal | ReactivationRefusal;

/** A refusal that only a reactivation gives (TAX-32). */
type ReactivationOnlyRefusal = Extract<
  ReactivationRefusal,
  Readonly<{
    kind: 'not_withdrawn' | 'absorbed_by_merge' | 'withdrawn_by_split' | 'unconfirmed_points';
  }>
>;

/**
 * Why a decision was not taken, other than "changed elsewhere": a refusal of its operation,
 * a rejection without its reason, or a server that cannot answer.
 */
export type DecisionRefusal =
  | Exclude<OperationRefusal, ChangedElsewhere<EventTypeRow>>
  | typeof REASON_MISSING
  | Readonly<{ kind: 'unavailable' }>;

/**
 * The operation of a decision, run in the decision's transaction, with what it composes: the
 * release of the articles of a rejected proposal has a refusal of its own (DET-36).
 */
export type DecisionRun = (
  tx: Transaction,
  target: DecisionTarget,
) => Promise<Result<EventTypeRow, OperationRefusal | ArticleStatusRefusal>>;

const NO_LONGER_EXISTS = { kind: 'no_longer_exists' } as const;
const UNAVAILABLE = { kind: 'unavailable' } as const;
const NONE = sentence('taxonomy.valueNone');
const YES = sentence('taxonomy.valueYes');
const NO = sentence('taxonomy.valueNo');
const TARGET = z.strictObject({ typeId: z.string(), expectedVersion: z.int() });

/** What a breach of the wording rules says, for the comment of a rejection or the reason of a withdrawal (DSN-20, DSN-21). */
function breachSentence(breach: TextRuleBreach, isComment: boolean): string {
  if (breach.kind === 'too_long') {
    const values = { length: formatCount(breach.length), max: formatCount(breach.maxLength) };
    return isComment
      ? sentence('taxonomy.commentTooLong', values)
      : sentence('taxonomy.withdrawalReasonTooLong', values);
  }
  const { character } = breach;
  return isComment
    ? sentence('taxonomy.commentQuotationMark', { character })
    : sentence('taxonomy.withdrawalReasonQuotationMark', { character });
}

/** The answer to a refusal on the field `field`, one sentence per message. */
function onField(field: string, messages: readonly string[]): FailureMessage {
  return { message: messages.join(' '), fieldErrors: { [field]: messages } };
}

/** The answer to a checklist with unconfirmed points: the error of each one beside its box (TAX-12, TAX-32). */
function onUnconfirmedPoints(
  refusal: Extract<ReactivationOnlyRefusal, Readonly<{ kind: 'unconfirmed_points' }>>,
): FailureMessage {
  const errors = Object.entries(
    sheetRefusalErrors(refusal, { prefix: '', bounds: coverageThresholdBounds }),
  );
  return {
    message: errors.map(([, message]) => message).join(' '),
    fieldErrors: Object.fromEntries(errors.map(([name, message]) => [name, [message]])),
  };
}

/**
 * What the form says of a refusal other than those of a reactivation alone, on the whole
 * form or on the field it concerns (CL-TAX-11, CL-IHM-19).
 */
function refusalMessage(
  refusal: Exclude<DecisionRefusal, ReactivationOnlyRefusal>,
): FailureMessage {
  switch (refusal.kind) {
    case 'no_longer_exists': {
      return { message: sentence('interface.itemNoLongerExists') };
    }
    case 'not_proposed': {
      const status = label('EventTypeStatus', refusal.status);
      return { message: sentence('taxonomy.typeNotProposed', { status }) };
    }
    case 'not_rejected': {
      const status = label('EventTypeStatus', refusal.status);
      return { message: sentence('taxonomy.typeNotRejected', { status }) };
    }
    case 'not_validated': {
      const status = label('EventTypeStatus', refusal.status);
      return { message: sentence('taxonomy.typeNotValidated', { status }) };
    }
    case 'reason_missing': {
      return onField(REASON_FIELD, [sentence('taxonomy.rejectionReasonMissing')]);
    }
    case 'invalid_comment': {
      return onField(
        COMMENT_FIELD,
        refusal.breaches.map((breach) => breachSentence(breach, true)),
      );
    }
    case 'invalid_reason': {
      const { problem } = refusal;
      return onField(
        REASON_FIELD,
        problem === 'required'
          ? [sentence('taxonomy.withdrawalReasonRequired')]
          : problem.map((breach) => breachSentence(breach, false)),
      );
    }
    case 'unavailable': {
      return { message: sentence('taxonomy.decisionNotSaved') };
    }
  }
}

/** What the form says of a refusal that only a reactivation gives (TAX-32, CL-IHM-19). */
function reactivationRefusalMessage(refusal: ReactivationOnlyRefusal): FailureMessage {
  switch (refusal.kind) {
    case 'not_withdrawn': {
      const status = label('EventTypeStatus', refusal.status);
      return { message: sentence('taxonomy.typeNoLongerWithdrawn', { status }) };
    }
    case 'absorbed_by_merge': {
      return { message: sentence('taxonomy.mergedTypeNotReactivated') };
    }
    case 'withdrawn_by_split': {
      return { message: sentence('taxonomy.splitTypeNotReactivated') };
    }
    case 'unconfirmed_points': {
      return onUnconfirmedPoints(refusal);
    }
  }
}

/** Whether only a reactivation gives `refusal` (TAX-32). */
function isReactivationOnly(refusal: DecisionRefusal): refusal is ReactivationOnlyRefusal {
  return (
    refusal.kind === 'not_withdrawn' ||
    refusal.kind === 'absorbed_by_merge' ||
    refusal.kind === 'withdrawn_by_split' ||
    refusal.kind === 'unconfirmed_points'
  );
}

/** The text of an element of a sheet, "None" while it is empty (TAX-01). */
const textOf = (text: string | null): string => text ?? NONE;

/** A number of the coverage threshold, "None" while the sheet has none (CL-TAX-14). */
const countOf = (count: number | null): string => (count === null ? NONE : formatCount(count));

/** A mark of a sheet, "Yes" or "No" (TAX-01). */
const yesOrNo = (isSet: boolean): string => (isSet ? YES : NO);

/**
 * The plain values of the type as it now stands, for the notice: its status and every
 * element of its sheet, so that the owner sees whichever changed (CL-IHM-18, TAX-01).
 */
function currentSheetOf(row: EventTypeRow): CurrentSheet {
  return {
    version: row.rowVersion,
    facts: [
      [sentence('taxonomy.typeStatus'), label('EventTypeStatus', row.status)],
      [sheetFieldLabel('name'), row.name],
      [sheetFieldLabel('definition'), textOf(row.definition)],
      [sheetFieldLabel('inclusionCriteria'), textOf(row.inclusionCriteria)],
      [sheetFieldLabel('exclusionCriteria'), textOf(row.exclusionCriteria)],
      [sheetFieldLabel('datingRule'), textOf(row.datingRule)],
      [sheetFieldLabel('knownInAdvance'), yesOrNo(row.knownInAdvance)],
      [sheetFieldLabel('coverageThresholdOutlets'), countOf(row.coverageThresholdOutlets)],
      [sheetFieldLabel('coverageThresholdDays'), countOf(row.coverageThresholdDays)],
      [sheetFieldLabel('genericExample'), textOf(row.genericExample)],
      [
        sheetFieldLabel('documentationDifficulty'),
        row.documentationDifficulty === null
          ? NONE
          : valueLabel('DocumentationDifficulty', row.documentationDifficulty),
      ],
      [sheetFieldLabel('cautionNotes'), textOf(row.cautionNotes)],
      [sheetFieldLabel('isIntimateSubject'), yesOrNo(row.isIntimateSubject)],
      [
        sheetFieldLabel('switchedOffCriterion'),
        row.switchedOffCriterion === null
          ? NONE
          : valueLabel('DoubtfulCaseCriterion', row.switchedOffCriterion),
      ],
    ],
  };
}

/**
 * A refusal as the form shows it: the type as it now stands for a stale version (CL-IHM-18).
 * A refusal of the articles' release is a string, whose `reason_missing` is no rejection form
 * without a reason: the decision cannot be saved now, and the owner has nothing to put right.
 */
function shownRefusal(
  error: OperationRefusal | ArticleStatusRefusal | DatabaseError,
): DecisionRefusal | ChangedElsewhere<CurrentSheet> {
  if (typeof error === 'string' || error.kind === 'database-not-configured') {
    return UNAVAILABLE;
  }
  return error.kind === 'changed_elsewhere'
    ? changedElsewhere(currentSheetOf(error.current))
    : error;
}

/** The messages of a decision whose success says `succeeded`. */
function messagesOf(succeeded: string): ActionMessages<DecisionRefusal> {
  return {
    succeeded,
    changedElsewhere: sentence('interface.changedElsewhereMessage'),
    failed: (refusal) =>
      isReactivationOnly(refusal) ? reactivationRefusalMessage(refusal) : refusalMessage(refusal),
  };
}

/**
 * The open session of the device, which a decision requires (TRV-58): a device without one
 * goes to the login page, which comes back to the sheet; a session that cannot be read is
 * a decision that cannot be saved.
 */
async function sessionRefusal(typeId: string): Promise<DecisionRefusal | undefined> {
  const session = await requireSession(paths.typeSheet(typeId));
  if (session.ok) {
    return undefined;
  }
  if ('redirect' in session.error) {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- auth writes the target, a login or choose-password address, as a string, which typed routes cannot check, as the screen guard does
    redirect(session.error.redirect as Route);
  }
  return UNAVAILABLE;
}

/**
 * Takes a decision of the type sheet for an open session only (TRV-58), with the messages
 * of `succeeded`: a device without a session goes to the login page, which comes back to
 * the sheet, and a refused session touches no other row. A form that the action refused
 * before its operation (`decision` failed) changes nothing. Otherwise the operation runs in
 * one `transaction()`, which a refusal rolls back, with the version that the page showed;
 * once committed, the page is rendered again with the type's new status (CL-IHM-18).
 */
export async function decide(
  target: unknown,
  succeeded: string,
  decision: Result<DecisionRun, DecisionRefusal>,
): Promise<DecisionState> {
  const messages = messagesOf(succeeded);
  const parsed = TARGET.safeParse(target);
  if (!parsed.success) {
    return toActionState<never, DecisionRefusal, CurrentSheet>(err(NO_LONGER_EXISTS), messages);
  }
  const refused = await sessionRefusal(parsed.data.typeId);
  if (refused !== undefined) {
    return toActionState<never, DecisionRefusal, CurrentSheet>(err(refused), messages);
  }
  if (!decision.ok) {
    return toActionState<never, DecisionRefusal, CurrentSheet>(decision, messages);
  }
  const run = decision.value;
  const result = await transaction(async (tx) => run(tx, parsed.data));
  if (!result.ok) {
    return toActionState<never, DecisionRefusal, CurrentSheet>(
      err(shownRefusal(result.error)),
      messages,
    );
  }
  refresh();
  return toActionState<EventTypeRow, DecisionRefusal, CurrentSheet>(result, messages);
}
