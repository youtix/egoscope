'use client';

import { OnlineOnlySubmit } from '@/lib/offline';
import {
  ChangedElsewhereNotice,
  DefinitionList,
  Form,
  FormField,
  Notice,
  TextInput,
} from '@/lib/ui';
import { sentence } from '@/lib/wording';

import { ADDRESS_FIELD } from './form-fields';
import { useSettingAction } from './use-setting-action';

import type { ShownSetting } from './form-fields';
import type { SettingAction } from './use-setting-action';
import type { ReactNode } from 'react';

export type AddressFormProps = Readonly<{
  /** The Server Action that saves the address. */
  action: SettingAction;
  /** The research tool address in force, empty when there is none, and its version. */
  address: ShownSetting;
}>;

/** An address as the notice of a change made elsewhere shows it: "No address" when it is empty. */
const shownAddress = (address: string): string =>
  address === '' ? sentence('interface.noAddress') : address;

/**
 * The research tool address (IHM-44): optional, empty at first, no tool preset, suggested
 * or named (Q-02). An empty field clears it; a value outside the bounds is refused with
 * them (CL-TRV-16) and stays in the field. An address changed elsewhere meanwhile shows
 * beside the owner's kept input (CL-IHM-18); offline, the button says why it is
 * unavailable (IHM-58).
 */
export function AddressForm({ action, address }: AddressFormProps): ReactNode {
  const [state, dispatch] = useSettingAction(action, address.version);
  return (
    <Form
      action={dispatch}
      errors={state.errors}
      message={state.message}
      errorSummaryTitle={sentence('interface.researchToolAddressNotSaved')}
    >
      <Notice
        tone="success"
        message={state.saved === true ? sentence('interface.researchToolAddressSaved') : undefined}
      />
      {state.current !== undefined && (
        <ChangedElsewhereNotice
          title={sentence('interface.changedElsewhereTitle')}
          message={sentence('interface.changedElsewhereMessage')}
          currentVersionTitle={sentence('interface.currentVersionTitle')}
        >
          <DefinitionList
            items={[
              {
                term: sentence('interface.researchToolAddress'),
                details: shownAddress(state.current.value),
              },
            ]}
          />
        </ChangedElsewhereNotice>
      )}
      <FormField
        name={ADDRESS_FIELD}
        label={sentence('interface.researchToolAddress')}
        hint={sentence('interface.researchToolAddressHint')}
      >
        <TextInput type="url" inputMode="url" autoComplete="off" defaultValue={address.value} />
      </FormField>
      <div>
        <OnlineOnlySubmit label={sentence('interface.saveResearchToolAddress')} />
      </div>
    </Form>
  );
}
