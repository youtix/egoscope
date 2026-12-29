'use client';

import { useActionState, useMemo } from 'react';

import { OnlineOnlySubmit } from '@/lib/offline';
import {
  Card,
  ChangedElsewhereNotice,
  DefinitionList,
  Form,
  FormField,
  Notice,
  RadioGroup,
  Textarea,
} from '@/lib/ui';
import { sentence, valueLabel } from '@/lib/wording';

import {
  COMMENT_FIELD,
  EXCLUSION_REASONS,
  REASON_FIELD,
  REINSTATEMENT_REASONS,
} from './case-decision-fields';

import type { CaseDecisionState, CaseDecisionTarget, ReviewFlagTarget } from './case-block-actions';
import type { DecisionKind } from './case-decision-fields';
import type { ActionState } from '@/lib/result';
import type { FieldErrors, SelectOption } from '@/lib/ui';
import type { ReactNode } from 'react';

export type CaseDecisionFormProps = Readonly<{
  /** The Server Action that takes the decision, given the case, the decision and the version. */
  action: (target: CaseDecisionTarget, formData: FormData) => Promise<CaseDecisionState>;
  caseId: number;
  /** The decision that the case can take now (SEN-17). */
  kind: DecisionKind;
  /** The version of the case that the page shows (CL-IHM-18). */
  version: number;
}>;

/** What a decision offers: its reasons, which of them a comment explains, and its texts. */
type DecisionTexts = Readonly<{
  reasons: readonly SelectOption[];
  /** The label of the reason that requires a comment (SEN-17). */
  commentedReason: string;
  /** The text of the button that takes the decision. */
  submit: string;
  /** The title of the summary of a refusal. */
  refused: string;
}>;

const DECISIONS: Readonly<Record<DecisionKind, DecisionTexts>> = {
  exclude: {
    reasons: EXCLUSION_REASONS.map((reason) => ({
      value: reason,
      label: valueLabel('ManualExclusionReason', reason),
    })),
    commentedReason: valueLabel('ManualExclusionReason', 'other_confounding_factor'),
    submit: sentence('sensitivity.excludeTheCase'),
    refused: sentence('sensitivity.caseNotExcluded'),
  },
  reinstate: {
    reasons: REINSTATEMENT_REASONS.map((reason) => ({
      value: reason,
      label: valueLabel('ManualReinstatementReason', reason),
    })),
    commentedReason: valueLabel('ManualReinstatementReason', 'criterion_unsuited_to_case'),
    submit: sentence('sensitivity.reinstateTheCase'),
    refused: sentence('sensitivity.caseNotReinstated'),
  },
};
const NO_ERRORS: FieldErrors = {};

/** The error of each field that the last attempt refused, as the form shows it. */
function fieldErrorsOf(answer: CaseDecisionState): FieldErrors {
  return answer.status === 'failed'
    ? Object.fromEntries(
        Object.entries(answer.fieldErrors).map(([name, messages]) => [
          name,
          (messages ?? []).join(' '),
        ]),
      )
    : NO_ERRORS;
}

/** What the last attempt answered above the fields: the case as it now stands, or the decision taken (CL-IHM-18). */
function Answer({ answer }: Readonly<{ answer: CaseDecisionState }>): ReactNode {
  return (
    <>
      <Notice tone="success" message={answer.status === 'succeeded' ? answer.message : undefined} />
      {answer.status === 'changed_elsewhere' && (
        <ChangedElsewhereNotice
          title={sentence('interface.changedElsewhereTitle')}
          message={answer.message}
          currentVersionTitle={sentence('interface.currentVersionTitle')}
        >
          <DefinitionList
            items={answer.current.facts.map(([term, details]) => ({ term, details }))}
          />
        </ChangedElsewhereNotice>
      )}
    </>
  );
}

/**
 * The exclusion of a measured case or the reinstatement of an excluded one (SEN-17, IHM-25,
 * CA-IHM-21): the reasons of the closed list of that decision alone, under the reminder that
 * none concerns performance, and the comment that one of them requires. Offline, it is
 * unavailable and says why (IHM-58). A refusal keeps the owner's input with what to put
 * right; a case changed meanwhile shows as it now stands, and the next attempt decides on
 * that version (CL-IHM-18). A decision taken says so, and the form then offers the opposite
 * one, its fields empty.
 */
export function CaseDecisionForm({
  action,
  caseId,
  kind,
  version,
}: CaseDecisionFormProps): ReactNode {
  /**
   * What the form keeps from one attempt to the next: the last answer, the newest version
   * that a notice showed, and how many decisions it took, which tells its fields apart.
   */
  type Attempts = Readonly<{ answer: CaseDecisionState; shownVersion: number; taken: number }>;
  const [{ answer, taken }, dispatch] = useActionState(
    async (previous: Attempts, formData: FormData): Promise<Attempts> => {
      // A row's version only grows: the newer of the page's and the notice's is the one shown.
      const expectedVersion = Math.max(version, previous.shownVersion);
      const next = await action({ caseId, kind, expectedVersion }, formData);
      return {
        answer: next,
        shownVersion: next.status === 'changed_elsewhere' ? next.current.version : expectedVersion,
        taken: next.status === 'succeeded' ? previous.taken + 1 : previous.taken,
      };
    },
    { answer: { status: 'idle' }, shownVersion: version, taken: 0 },
  );
  const errors = useMemo(() => fieldErrorsOf(answer), [answer]);
  const { reasons, commentedReason, submit, refused } = DECISIONS[kind];
  const isWholeForm = answer.status === 'failed' && Object.keys(errors).length === 0;
  return (
    <Form
      action={dispatch}
      errors={errors}
      message={isWholeForm ? answer.message : undefined}
      errorSummaryTitle={refused}
    >
      <Answer answer={answer} />
      {/* The fields are new after each decision taken, so that what it sent leaves them. */}
      <div key={taken} className="flex flex-col gap-6">
        <RadioGroup
          name={REASON_FIELD}
          legend={sentence('sensitivity.statusReason')}
          hint={sentence('sensitivity.decisionReminder')}
          requiredMark={sentence('interface.requiredMark')}
          options={reasons}
        />
        <FormField
          name={COMMENT_FIELD}
          label={sentence('sensitivity.comment')}
          hint={sentence('sensitivity.decisionCommentHint', { reason: commentedReason })}
        >
          <Textarea />
        </FormField>
      </div>
      <OnlineOnlySubmit label={submit} />
    </Form>
  );
}

export type ReviewFlagFormsProps = Readonly<{
  /** The Server Action that records that the owner looked at a flag. */
  action: (target: ReviewFlagTarget) => Promise<ActionState>;
  caseId: number;
  /** The flags of the case that the owner has not looked at yet, each with its label. */
  flags: readonly Readonly<{ id: number; label: string }>[];
}>;

/**
 * "Keep as it is" on each review flag that the owner has not looked at yet (SEN-16, SEN-17,
 * CL-SEN-11): the flag stays on the case, its to-do item goes, and its form with it. Offline,
 * it is unavailable and says why (IHM-58). The answer to the last flag stays readable once
 * no form is left.
 */
export function ReviewFlagForms({ action, caseId, flags }: ReviewFlagFormsProps): ReactNode {
  /** The answer to the last "Keep as it is", and the flag it was pressed on. */
  type FlagAnswer = Readonly<{ flagId: number | null; answer: ActionState }>;
  const [{ flagId, answer }, dispatch] = useActionState(
    async (_previous: FlagAnswer, pressed: number): Promise<FlagAnswer> => ({
      flagId: pressed,
      answer: await action({ caseId, flagId: pressed }),
    }),
    { flagId: null, answer: { status: 'idle' } },
  );
  if (flags.length === 0 && answer.status !== 'succeeded') {
    return null;
  }
  return (
    <Card title={sentence('sensitivity.flagsToReview')}>
      <Notice tone="success" message={answer.status === 'succeeded' ? answer.message : undefined} />
      {flags.length > 0 && <p>{sentence('sensitivity.keepFlagHint')}</p>}
      {flags.map(({ id, label }) => (
        <div key={id} role="group" aria-label={label} className="flex flex-col gap-3">
          <p className="font-medium">{label}</p>
          <Form
            action={() => {
              dispatch(id);
            }}
            message={flagId === id && answer.status === 'failed' ? answer.message : undefined}
            errorSummaryTitle={sentence('sensitivity.flagNotKept')}
          >
            <OnlineOnlySubmit label={sentence('sensitivity.keepAsItIs')} />
          </Form>
        </div>
      ))}
    </Card>
  );
}
