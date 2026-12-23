'use client';

import { useActionState } from 'react';

import { OnlineOnlySubmit } from '@/lib/offline';
import { ChangedElsewhereNotice, DefinitionList, Form } from '@/lib/ui';
import { sentence } from '@/lib/wording';

import type { DeclineState, HideState } from './todo-list-actions';
import type { ReactNode } from 'react';

/** "Hide" on one incident: the Server Action with the incident bound to it. */
export type HideAction = () => Promise<HideState>;

/** "Not now" on one pause suggestion: the Server Action with the player bound to it. */
export type DeclineAction = (expectedVersion: number) => Promise<DeclineState>;

const HIDE_IDLE: HideState = { status: 'idle' };
const DECLINE_IDLE: DeclineState = { status: 'idle' };

/** The message of a refusal, which the form's summary shows; none otherwise. */
function messageOf(state: HideState | DeclineState): string | undefined {
  return state.status === 'failed' ? state.message : undefined;
}

/**
 * "Hide", the owner's only action on an incident (IHM-20, CL-IHM-20): once done, the
 * refreshed list no longer shows the incident and counts it among the hidden ones.
 * Offline, the button is disabled and says why (IHM-58).
 */
export function HideForm({ action }: Readonly<{ action: HideAction }>): ReactNode {
  const [state, dispatch] = useActionState(async () => action(), HIDE_IDLE);
  return (
    <Form
      action={dispatch}
      message={messageOf(state)}
      errorSummaryTitle={sentence('interface.incidentNotHiddenTitle')}
    >
      <OnlineOnlySubmit label={sentence('interface.hide')} />
    </Form>
  );
}

/**
 * "Not now" on a pause suggestion (JOU-22): sends the version of the player that Home
 * showed, or, after a refusal because he changed elsewhere, the version that the notice
 * shows, or Home's when Home shows a later one since, so that a second press applies to
 * the player as he now stands (CL-IHM-18). When the notice says the pause is no longer
 * suggested, as after the same answer given elsewhere, it offers no second press.
 * Offline, the button is disabled and says why (IHM-58).
 */
export function DeclineForm({
  action,
  version,
}: Readonly<{ action: DeclineAction; version: number }>): ReactNode {
  const [state, dispatch] = useActionState(
    async (previous: DeclineState) =>
      action(
        previous.status === 'changed_elsewhere'
          ? Math.max(previous.current.version, version)
          : version,
      ),
    DECLINE_IDLE,
  );
  const isAnswered = state.status === 'changed_elsewhere' && !state.current.isSuggested;
  return (
    <Form
      action={dispatch}
      message={messageOf(state)}
      errorSummaryTitle={sentence('interface.suggestionNotDeclinedTitle')}
    >
      {state.status === 'changed_elsewhere' && (
        <ChangedElsewhereNotice
          title={sentence('interface.changedElsewhereTitle')}
          message={state.message}
          currentVersionTitle={sentence('interface.currentVersionTitle')}
        >
          <DefinitionList
            items={[{ term: sentence('players.status'), details: state.current.status }]}
          />
          <p>{state.current.suggestion}</p>
        </ChangedElsewhereNotice>
      )}
      {!isAnswered && <OnlineOnlySubmit label={sentence('interface.notNow')} />}
    </Form>
  );
}
