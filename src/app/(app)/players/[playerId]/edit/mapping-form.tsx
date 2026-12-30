'use client';

import { useActionState } from 'react';

import { OnlineOnlySubmit, useOnlineStatus } from '@/lib/offline';
import { ConfirmDialog, Form, RadioGroup, TextLink } from '@/lib/ui';
import { sentence } from '@/lib/wording';

import { IDENTITY_FIELD } from './mapping-fields';

import type { MappingFormState } from './mapping-fields';
import type { SelectOption } from '@/lib/ui';
import type { ReactNode } from 'react';

/** A Server Action on the mapping of the player shown. */
type MappingAction = (previous: MappingFormState, formData: FormData) => Promise<MappingFormState>;

export type MappingConfirmationProps = Readonly<{
  action: MappingAction;
  /** The candidates that the owner can confirm, each a source identity and its line, in the order of the search. */
  candidates: readonly SelectOption[];
  /** The identity that a replacement source's crosswalk preselected, if it is among them (CL-TRV-14). */
  preselected?: string | undefined;
}>;

const IDLE: MappingFormState = {};

/**
 * The confirmation of one candidate as the player's identity in the stats source (JOU-10,
 * STA-03): the preselected one is chosen at first (CL-TRV-14), and none otherwise. A
 * refusal keeps the choice and says why, with a link to the page of the followed player
 * who has the identity already (CL-JOU-04). Offline, it says why it is unavailable (IHM-58).
 */
export function MappingConfirmation({
  action,
  candidates,
  preselected,
}: MappingConfirmationProps): ReactNode {
  const [state, dispatch] = useActionState(action, IDLE);
  return (
    <Form
      action={dispatch}
      errors={state.errors}
      message={state.message}
      errorSummaryTitle={sentence('players.identityNotSaved')}
    >
      {state.followedAs !== undefined && (
        <p>
          <TextLink href={state.followedAs.page} label={state.followedAs.displayName} />
        </p>
      )}
      <RadioGroup
        name={IDENTITY_FIELD}
        legend={sentence('players.candidatesInSource')}
        options={candidates}
        {...(preselected !== undefined && { defaultValue: preselected })}
      />
      <div>
        <OnlineOnlySubmit label={sentence('players.confirmIdentity')} />
      </div>
    </Form>
  );
}

/**
 * The change of an established mapping (JOU-12): a dialog says that nothing is fetched for
 * the player until the owner confirms an identity (CL-JOU-11), and only its confirmation
 * reopens the search. Offline, it says why it is unavailable (IHM-58).
 */
export function MappingChange({ action }: Readonly<{ action: MappingAction }>): ReactNode {
  const [state, dispatch] = useActionState(action, IDLE);
  const isOffline = useOnlineStatus() === 'offline';
  return (
    <Form
      action={dispatch}
      message={state.message}
      errorSummaryTitle={sentence('players.identityNotSaved')}
    >
      <div>
        <ConfirmDialog
          triggerLabel={sentence('players.changeMapping')}
          title={sentence('players.changeMappingTitle')}
          description={sentence('players.changeMappingDescription')}
          confirmLabel={sentence('players.changeMapping')}
          cancelLabel={sentence('players.keepMapping')}
          {...(isOffline && { disabledReason: sentence('interface.unavailableOffline') })}
        />
      </div>
    </Form>
  );
}
