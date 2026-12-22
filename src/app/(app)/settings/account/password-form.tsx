'use client';

import { useActionState } from 'react';

import { OnlineOnlySubmit } from '@/lib/offline';
import { Form, FormField, Notice, PasswordInput } from '@/lib/ui';
import { formatCount, sentence } from '@/lib/wording';

import { CURRENT_PASSWORD_FIELD, NEW_PASSWORD_FIELD, NOTHING_SENT } from './form-input';

import type { PasswordChangeState } from './form-input';
import type { ReactNode } from 'react';

export type PasswordFormProps = Readonly<{
  /** The action that changes the password. */
  action: (previous: PasswordChangeState, formData: FormData) => Promise<PasswordChangeState>;
  /** The minimum length of a password, `auth.passwordMinLength` (TRV-60). */
  minLength: number;
}>;

/**
 * The password change of the account settings (IHM-09, TRV-60, CL-TRV-15): the current
 * password, which the change requires, and the new one, with the minimum length and the
 * logout of every other device stated before the save; the phone's password manager can
 * fill both, and each shows in clear on request. Offline, the save is unavailable and
 * says why (IHM-57).
 */
export function PasswordForm({ action, minLength }: PasswordFormProps): ReactNode {
  const [state, dispatch] = useActionState(action, NOTHING_SENT);
  const k = formatCount(minLength);
  return (
    <Form
      action={dispatch}
      errors={state.errors}
      message={state.message}
      errorSummaryTitle={sentence('interface.passwordNotSaved')}
    >
      <Notice
        tone="success"
        message={state.saved === true ? sentence('interface.passwordChanged') : undefined}
      />
      <FormField name={CURRENT_PASSWORD_FIELD} label={sentence('interface.currentPassword')}>
        <PasswordInput
          autoComplete="current-password"
          revealLabel={sentence('interface.showPassword')}
        />
      </FormField>
      <FormField
        name={NEW_PASSWORD_FIELD}
        label={sentence('interface.newPassword')}
        hint={sentence('interface.passwordChangeHint', { k })}
      >
        <PasswordInput
          autoComplete="new-password"
          revealLabel={sentence('interface.showPassword')}
        />
      </FormField>
      <OnlineOnlySubmit label={sentence('interface.savePassword')} />
    </Form>
  );
}
