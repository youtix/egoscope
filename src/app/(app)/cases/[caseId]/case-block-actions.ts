'use server';

import { refresh } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';

import { requireSession } from '@/lib/auth';
import { getDb, transaction } from '@/lib/db';
import { paths } from '@/lib/navigation';
import { changedElsewhere, err, toActionState } from '@/lib/result';
import { requestRun } from '@/lib/scheduler';
import { acknowledgeReviewFlag, excludeCase, getCase, reinstateCase } from '@/lib/sensitivity';
import { registry } from '@/lib/tasks';
import { formatCount, label, sentence, valueLabel } from '@/lib/wording';

import { COMMENT_FIELD, DECISION_KINDS, REASON_FIELD } from './case-decision-fields';

import type { DecisionKind } from './case-decision-fields';
import type { Database, DatabaseError } from '@/lib/db';
import type {
  ActionMessages,
  ActionState,
  ChangedElsewhere,
  FailureMessage,
  Result,
} from '@/lib/result';
import type { CaseDecisionItem, CaseDetail, CaseStatus, DecisionRefusal } from '@/lib/sensitivity';
import type { Route } from 'next';

/** The case that the form decides on, the decision it takes, and the version of the case that the page showed (CL-IHM-18). */
export type CaseDecisionTarget = Readonly<{
  caseId: number;
  kind: DecisionKind;
  expectedVersion: number;
}>;

/** The review flag that the owner looked at, and the case that carries it (SEN-16). */
export type ReviewFlagTarget = Readonly<{ caseId: number; flagId: number }>;

/**
 * The case as it now stands, which the "changed elsewhere" notice shows in plain values,
 * and its version, which the next attempt sends (CL-IHM-18).
 */
type CurrentCase = Readonly<{
  version: number;
  facts: readonly (readonly [term: string, details: string])[];
}>;

/** What the decision form shows after an attempt. */
export type CaseDecisionState = ActionState<CurrentCase>;

/** A refusal of a decision other than "changed elsewhere", or a server that cannot answer. */
type Refusal =
  Exclude<DecisionRefusal, ChangedElsewhere<unknown>> | Readonly<{ kind: 'unavailable' }>;

/** A rule of the wording that the comment breaks. */
type Breach = Extract<DecisionRefusal, { kind: 'invalid_comment' }>['breaches'][number];

// The identifier of a case or of a flag, as their integer columns hold it.
const IDENTIFIER = z.int32().positive();
// The targets that the page binds to its forms: a Server Action is a public address.
const DECISION_TARGET = z.strictObject({
  caseId: IDENTIFIER,
  kind: z.enum(DECISION_KINDS),
  expectedVersion: z.int(),
});
const FLAG_TARGET = z.strictObject({ caseId: IDENTIFIER, flagId: IDENTIFIER });
// A field left empty, or absent as an unchosen reason is, reads as an empty text, which the
// operation judges in its turn, after the version (CL-IHM-34).
const FIELDS = z.object({ reason: z.string().catch(''), comment: z.string().catch('') });

const NO_LONGER_EXISTS = { kind: 'no_longer_exists' } as const;
const UNAVAILABLE = { kind: 'unavailable' } as const;

/** What a refusal of the comment says, one sentence per broken rule (DSN-20, DSN-21). */
function breachSentence(breach: Breach): string {
  return breach.kind === 'too_long'
    ? sentence('sensitivity.decisionCommentTooLong', {
        length: formatCount(breach.length),
        max: formatCount(breach.maxLength),
      })
    : sentence('sensitivity.decisionCommentQuotationMark', { character: breach.character });
}

/** The answer to a refusal of the field `field`, one sentence per message. */
function onField(field: string, messages: readonly string[]): FailureMessage {
  return { message: messages.join(' '), fieldErrors: { [field]: messages } };
}

/** The answer to a refusal: the field it concerns, or a message on the whole form (SEN-17, CL-IHM-19). */
function refusalMessage(refusal: Refusal): FailureMessage {
  switch (refusal.kind) {
    case 'no_longer_exists': {
      return { message: sentence('interface.itemNoLongerExists') };
    }
    case 'status_not_allowed': {
      const status = label('CaseStatus', refusal.status);
      return { message: sentence('sensitivity.decisionNotPossible', { status }) };
    }
    case 'invalid_reason': {
      return onField(REASON_FIELD, [sentence('sensitivity.decisionReasonMissing')]);
    }
    case 'comment_required': {
      return onField(COMMENT_FIELD, [sentence('sensitivity.decisionCommentMissing')]);
    }
    case 'invalid_comment': {
      return onField(
        COMMENT_FIELD,
        refusal.breaches.map((breach) => breachSentence(breach)),
      );
    }
    case 'unavailable': {
      return { message: sentence('sensitivity.decisionUnavailable') };
    }
  }
}

/** The messages of an action of the case whose success says `succeeded`. */
function messagesOf(succeeded: string): ActionMessages<Refusal> {
  return {
    succeeded,
    changedElsewhere: sentence('interface.changedElsewhereMessage'),
    failed: refusalMessage,
  };
}

// The operation of each decision, and what its form answers.
const DECISIONS = {
  exclude: { decide: excludeCase, messages: messagesOf(sentence('sensitivity.caseExcluded')) },
  reinstate: {
    decide: reinstateCase,
    messages: messagesOf(sentence('sensitivity.caseReinstated')),
  },
} as const satisfies Readonly<Record<DecisionKind, unknown>>;
const FLAG_KEPT = messagesOf(sentence('sensitivity.flagKept'));

/** The status that the case has now: the one its latest decision leaves, even before the recalculation it recorded has run (SEN-17, CL-SEN-12). */
function statusOf({ possibleDecision, status }: CaseDetail): CaseStatus {
  if (possibleDecision === null) {
    return status;
  }
  return possibleDecision === 'exclude' ? 'measured' : 'excluded';
}

/** The plain values of a decision: what, why and its comment (SEN-17). */
function decisionFacts(decision: CaseDecisionItem): CurrentCase['facts'] {
  const { kind, exclusionReason, reinstatementReason, comment } = decision;
  const reasons = [
    ...(exclusionReason === null ? [] : [valueLabel('ManualExclusionReason', exclusionReason)]),
    ...(reinstatementReason === null
      ? []
      : [valueLabel('ManualReinstatementReason', reinstatementReason)]),
  ];
  return [
    [sentence('sensitivity.manualDecision'), valueLabel('ManualDecisionKind', kind)],
    ...reasons.map((reason) => [sentence('sensitivity.statusReason'), reason] as const),
    ...(comment === null ? [] : [[sentence('sensitivity.comment'), comment] as const]),
  ];
}

/** The case as it now stands, for the notice: its status, then the latest decision on its measured game (CL-IHM-18, CL-SEN-12). */
function currentOf(detail: CaseDetail): CurrentCase {
  const latest = detail.decisions.findLast(
    ({ measuredGameId }) => measuredGameId === detail.measuredGame?.id,
  );
  return {
    version: detail.rowVersion,
    facts: [
      [sentence('sensitivity.caseStatus'), label('CaseStatus', statusOf(detail))],
      ...(latest === undefined ? [] : decisionFacts(latest)),
    ],
  };
}

/** The reason and the comment that a decision form sends. */
function fieldsOf(formData: FormData): z.infer<typeof FIELDS> {
  return FIELDS.parse({
    reason: formData.get(REASON_FIELD),
    comment: formData.get(COMMENT_FIELD),
  });
}

/**
 * The refusal of a decision as the form shows it: a stale version comes with the case read
 * again once the transaction is over, since the row it carries holds neither its decisions
 * nor the status they leave; a case that went meanwhile no longer exists.
 */
async function shownRefusal(
  db: Database,
  refusal: DecisionRefusal | DatabaseError,
): Promise<Refusal | ChangedElsewhere<CurrentCase>> {
  if (refusal.kind === 'database-not-configured') {
    return UNAVAILABLE;
  }
  if (refusal.kind !== 'changed_elsewhere') {
    return refusal;
  }
  const detail = await getCase(db, refusal.current.id);
  return detail === null ? NO_LONGER_EXISTS : changedElsewhere(currentOf(detail));
}

/**
 * The database of an action on case `caseId`, for an open session only (TRV-58): a device
 * without one goes to the login page, which comes back to the case; a session or a database
 * that the server cannot read is an action that cannot be saved.
 */
async function openedDatabase(caseId: number): Promise<Result<Database, typeof UNAVAILABLE>> {
  const session = await requireSession(paths.case(caseId));
  if (!session.ok) {
    return 'redirect' in session.error
      ? // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- auth writes the target, a login or choose-password address, as a string, as screen-guard.ts reads it, so typed routes cannot check it
        redirect(session.error.redirect as Route)
      : err(UNAVAILABLE);
  }
  const database = await getDb();
  return database.ok ? { ok: true, value: database.db } : err(UNAVAILABLE);
}

/**
 * Excludes or reinstates a case by the owner's hand from its detail (SEN-17, IHM-25,
 * CA-SEN-10): for an open session only (TRV-58), with a reason of the closed list of the
 * decision and the comment that it may require, if the case is still at the version that the
 * page showed (CL-IHM-18). The decision, its journal entry and the recalculation it records
 * are one transaction; once it has committed, the recalculation is requested, whatever the
 * request answers, since the recorded job waits for the next run (CL-SEN-16), and the page
 * is rendered again. A refusal writes nothing, requests nothing and tells the form what to
 * put right, or the case as it now stands.
 */
export async function decideCase(
  target: CaseDecisionTarget,
  formData: FormData,
): Promise<CaseDecisionState> {
  const parsed = DECISION_TARGET.safeParse(target);
  if (!parsed.success) {
    return toActionState(err(NO_LONGER_EXISTS), DECISIONS.exclude.messages);
  }
  const { caseId, kind, expectedVersion } = parsed.data;
  const { decide, messages } = DECISIONS[kind];
  const database = await openedDatabase(caseId);
  if (!database.ok) {
    return toActionState(database, messages);
  }
  const result = await transaction(async (tx) =>
    decide(tx, caseId, { ...fieldsOf(formData), expectedVersion }),
  );
  if (!result.ok) {
    return toActionState(err(await shownRefusal(database.value, result.error)), messages);
  }
  await requestRun(database.value, registry(), 'recalculation');
  refresh();
  return toActionState(result, messages);
}

/**
 * "Keep as it is" on a review flag of a case (SEN-16, SEN-17, CL-SEN-11): for an open
 * session only (TRV-58), records that the owner looked at the flag, which stays on the case
 * while its to-do item goes (IHM-20). It changes no calculation, so it requests no run.
 */
export async function keepFlaggedCase(target: ReviewFlagTarget): Promise<ActionState> {
  const parsed = FLAG_TARGET.safeParse(target);
  if (!parsed.success) {
    return toActionState(err(NO_LONGER_EXISTS), FLAG_KEPT);
  }
  const { caseId, flagId } = parsed.data;
  const database = await openedDatabase(caseId);
  if (!database.ok) {
    return toActionState(database, FLAG_KEPT);
  }
  const result = await transaction(async (tx) => acknowledgeReviewFlag(tx, flagId));
  if (!result.ok) {
    const refusal: Refusal =
      result.error.kind === 'database-not-configured' ? UNAVAILABLE : result.error;
    return toActionState(err(refusal), FLAG_KEPT);
  }
  refresh();
  return toActionState(result, FLAG_KEPT);
}
