'use client';

import { useActionState, useMemo, useRef } from 'react';

import { OnlineOnlySubmit, useOnlineStatus } from '@/lib/offline';
import {
  ChangedElsewhereNotice,
  ConfirmDialog,
  DefinitionList,
  Form,
  FormField,
  Notice,
  RadioGroup,
  Textarea,
} from '@/lib/ui';
import { sentence } from '@/lib/wording';

import { COMMENT_FIELD, REASON_FIELD } from './sheet-block-fields';

import type { DecisionState, DecisionTarget } from './decision-run';
import type { FieldErrors, SelectOption } from '@/lib/ui';
import type { ReactNode } from 'react';

/** A Server Action of the type sheet, given the type and the version to change. */
type DecisionAction = (target: DecisionTarget, formData: FormData) => Promise<DecisionState>;

/** What every decision of the type sheet is given. */
export type DecisionProps = Readonly<{
  typeId: string;
  /** The version of the type that the page showed (CL-IHM-18). */
  version: number;
  action: DecisionAction;
}>;

/** The form of a decision as `useDecision` gives it. */
type Decision = Readonly<{
  state: DecisionState;
  dispatch: (formData: FormData) => void;
  errors: FieldErrors;
  message: string | undefined;
}>;

const IDLE: DecisionState = { status: 'idle' };
const NO_ERRORS: FieldErrors = {};

/** The error of each field that the last attempt refused, as the form shows it. */
function fieldErrorsOf(state: DecisionState): FieldErrors {
  return state.status === 'failed'
    ? Object.fromEntries(
        Object.entries(state.fieldErrors).map(([name, messages]) => [
          name,
          (messages ?? []).join(' '),
        ]),
      )
    : NO_ERRORS;
}

/**
 * The state of the form of a decision: its answer, its dispatch, and the errors and message
 * that it shows, the message only for a refusal that no field explains. Once a notice showed
 * the type as it now stands, every later attempt sends that version, or the page's when the
 * page shows a later one since (CL-IHM-18).
 */
export function useDecision({ typeId, version, action }: DecisionProps): Decision {
  const shownVersionRef = useRef<number | null>(null);
  const [state, dispatch] = useActionState(async (previous: DecisionState, formData: FormData) => {
    if (previous.status === 'changed_elsewhere') {
      shownVersionRef.current = previous.current.version;
    }
    // A row's version only grows: the newer of the page's and the notice's is the one shown.
    const expectedVersion = Math.max(version, shownVersionRef.current ?? version);
    return action({ typeId, expectedVersion }, formData);
  }, IDLE);
  const errors = useMemo(() => fieldErrorsOf(state), [state]);
  const message =
    state.status === 'failed' && Object.keys(errors).length === 0 ? state.message : undefined;
  return { state, dispatch, errors, message };
}

/** What the last attempt answered: the type as it now stands, or the decision taken (CL-IHM-18). */
export function Answer({ state }: Readonly<{ state: DecisionState }>): ReactNode {
  if (state.status === 'changed_elsewhere') {
    return (
      <ChangedElsewhereNotice
        title={sentence('interface.changedElsewhereTitle')}
        message={state.message}
        currentVersionTitle={sentence('interface.currentVersionTitle')}
      >
        <DefinitionList items={state.current.facts.map(([term, details]) => ({ term, details }))} />
      </ChangedElsewhereNotice>
    );
  }
  return (
    <Notice tone="success" message={state.status === 'succeeded' ? state.message : undefined} />
  );
}

type RejectDecisionProps = DecisionProps &
  Readonly<{
    /** The reasons of the closed list of TAX-13, each with its label, in their order. */
    reasons: readonly SelectOption[];
    /** Whether the proposal holds illustration sources, which the rejection erases (CL-TAX-16). */
    hasSources: boolean;
  }>;

/**
 * Reject a proposal (TAX-13, CL-TAX-11): a reason of the closed list, an optional comment,
 * then a confirmation, with a second question when the rejection erases illustration
 * sources, which cannot be brought back (CL-TAX-16). Offline, it is unavailable and says
 * why (IHM-58).
 */
export function RejectDecision({ reasons, hasSources, ...props }: RejectDecisionProps): ReactNode {
  const { state, dispatch, errors, message } = useDecision(props);
  const isOffline = useOnlineStatus() === 'offline';
  return (
    <Form
      action={dispatch}
      errors={errors}
      message={message}
      errorSummaryTitle={sentence('taxonomy.proposalNotRejected')}
    >
      <Answer state={state} />
      <RadioGroup
        name={REASON_FIELD}
        legend={sentence('taxonomy.rejectionReason')}
        requiredMark={sentence('interface.requiredMark')}
        options={reasons}
      />
      <FormField
        name={COMMENT_FIELD}
        label={sentence('taxonomy.rejectionComment')}
        hint={sentence('taxonomy.rejectionCommentHint')}
      >
        <Textarea />
      </FormField>
      <ConfirmDialog
        variant="danger"
        triggerLabel={sentence('taxonomy.rejectProposal')}
        title={sentence('taxonomy.rejectTitle')}
        description={sentence('taxonomy.rejectDescription')}
        confirmLabel={sentence('taxonomy.rejectConfirm')}
        cancelLabel={sentence('taxonomy.keepProposal')}
        {...(hasSources && {
          secondStep: {
            title: sentence('taxonomy.rejectSourcesTitle'),
            description: sentence('taxonomy.rejectSourcesDescription'),
            confirmLabel: sentence('taxonomy.rejectAndErase'),
          },
        })}
        {...(isOffline && { disabledReason: sentence('interface.unavailableOffline') })}
      />
    </Form>
  );
}

/** Reopen a rejected type, which becomes a proposal again with the sheet it had (TAX-14). */
export function ReopenDecision(props: DecisionProps): ReactNode {
  const { state, dispatch, errors, message } = useDecision(props);
  return (
    <Form
      action={dispatch}
      errors={errors}
      message={message}
      errorSummaryTitle={sentence('taxonomy.typeNotReopened')}
    >
      <Answer state={state} />
      <p className="text-ink-muted">{sentence('taxonomy.reopenHint')}</p>
      <OnlineOnlySubmit label={sentence('taxonomy.reopenType')} />
    </Form>
  );
}

/** Withdraw a validated type with the reason that the owner types (TAX-31, CL-TAX-11, SEN-19). */
export function WithdrawDecision(props: DecisionProps): ReactNode {
  const { state, dispatch, errors, message } = useDecision(props);
  return (
    <Form
      action={dispatch}
      errors={errors}
      message={message}
      errorSummaryTitle={sentence('taxonomy.typeNotWithdrawn')}
    >
      <Answer state={state} />
      <FormField
        name={REASON_FIELD}
        label={sentence('taxonomy.withdrawalReason')}
        hint={sentence('taxonomy.withdrawHint')}
        requiredMark={sentence('interface.requiredMark')}
      >
        <Textarea />
      </FormField>
      <OnlineOnlySubmit label={sentence('taxonomy.withdrawType')} />
    </Form>
  );
}
