'use client';

import { useActionState, useRef } from 'react';

import { OnlineOnlySubmit } from '@/lib/offline';
import { ChangedElsewhereNotice, DefinitionList, Form, RadioGroup } from '@/lib/ui';
import { sentence } from '@/lib/wording';

import { FILL_GAPS, KIND_FIELD, REDO } from './backtest-block-fields';

import type { BlockActionState, ProposalAcceptance, RequestUpdate } from './backtest-block-actions';
import type { ReactNode } from 'react';

/** A Server Action of the block, given what the form acts on. */
type BlockAction<T> = (
  target: T,
  previous: BlockActionState,
  formData: FormData,
) => Promise<BlockActionState>;

const IDLE: BlockActionState = { status: 'idle' };

/** The message on the whole form: why the last attempt did nothing. */
const messageOf = (state: BlockActionState): string | undefined =>
  state.status === 'refused' ? state.message : undefined;

export type RequestFormProps = Readonly<{
  action: BlockAction<string>;
  playerId: string;
  /** Whether the player is profiled, who chooses between "Fill gaps" and "Redo" (BKT-01). */
  isProfiled: boolean;
  /** Why no request can be made, before any type is validated (BKT-02). */
  disabledReason?: string;
}>;

/**
 * "Request a backtest" (BKT-01, BKT-02, BKT-07): for a profiled player, the choice between
 * "Fill gaps", checked, and "Redo"; unavailable, with why, offline or before any research
 * type is validated. A refusal keeps the choice and says what to put right.
 */
export function RequestForm({
  action,
  playerId,
  isProfiled,
  disabledReason,
}: RequestFormProps): ReactNode {
  const [state, dispatch] = useActionState(
    async (previous: BlockActionState, formData: FormData) => action(playerId, previous, formData),
    IDLE,
  );
  return (
    <Form
      action={dispatch}
      message={messageOf(state)}
      errorSummaryTitle={sentence('backtests.requestNotCreated')}
    >
      {isProfiled && (
        <RadioGroup
          name={KIND_FIELD}
          legend={sentence('backtests.requestKind')}
          hint={sentence('backtests.requestKindHint')}
          options={[
            { value: FILL_GAPS, label: sentence('backtests.fillGaps') },
            { value: REDO, label: sentence('backtests.redo') },
          ]}
          defaultValue={FILL_GAPS}
        />
      )}
      <OnlineOnlySubmit
        label={sentence('interface.requestBacktest')}
        {...(disabledReason !== undefined && { disabledReason })}
      />
    </Form>
  );
}

export type AcceptFormProps = Readonly<{
  action: BlockAction<ProposalAcceptance>;
  acceptance: ProposalAcceptance;
}>;

/** The acceptance of a proposed supplement (BKT-05, BKT-06), unavailable offline. */
export function AcceptForm({ action, acceptance }: AcceptFormProps): ReactNode {
  const [state, dispatch] = useActionState(
    async (previous: BlockActionState, formData: FormData) =>
      action(acceptance, previous, formData),
    IDLE,
  );
  return (
    <Form
      action={dispatch}
      message={messageOf(state)}
      errorSummaryTitle={sentence('backtests.supplementNotAccepted')}
    >
      <OnlineOnlySubmit label={sentence('backtests.acceptSupplement')} />
    </Form>
  );
}

export type UpdateFormProps = Readonly<{
  action: BlockAction<RequestUpdate>;
  playerId: string;
  requestId: number;
  /** The version of the request that the page showed (CL-IHM-18). */
  version: number;
}>;

/** The request as it now stands, after an attempt refused because it changed meanwhile (CL-IHM-18). */
function ChangedElsewhere({ state }: Readonly<{ state: BlockActionState }>): ReactNode {
  if (state.status !== 'changed_elsewhere') {
    return null;
  }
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

/**
 * The update of the player's request to do so that it takes a proposed type (BKT-05,
 * BKT-15, CL-BKT-26), unavailable offline. A request changed meanwhile shows as it now
 * stands, and every later attempt updates that version (CL-IHM-18).
 */
export function UpdateForm({ action, playerId, requestId, version }: UpdateFormProps): ReactNode {
  // The last version known of the request: the page's, then the one that the last
  // changed-elsewhere answer showed, kept through a later refusal for another reason.
  const knownVersionRef = useRef(version);
  const [state, dispatch] = useActionState(
    async (previous: BlockActionState, formData: FormData) => {
      if (previous.status === 'changed_elsewhere') {
        knownVersionRef.current = previous.current.version;
      }
      return action(
        { playerId, requestId, expectedVersion: knownVersionRef.current },
        previous,
        formData,
      );
    },
    IDLE,
  );
  return (
    <Form
      action={dispatch}
      message={messageOf(state)}
      errorSummaryTitle={sentence('backtests.requestNotUpdated')}
    >
      <ChangedElsewhere state={state} />
      <OnlineOnlySubmit label={sentence('backtests.updateRequest')} />
    </Form>
  );
}
