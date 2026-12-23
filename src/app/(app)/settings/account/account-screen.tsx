import { Card, PageHeader } from '@/lib/ui';
import { sentence } from '@/lib/wording';

import { changePasswordAction, logOutAllDevices, logOutThisDevice } from './actions';
import { LogOutForms } from './log-out-forms';
import { PasswordForm } from './password-form';

import type { ReactNode } from 'react';

export type AccountScreenProps = Readonly<{
  /** The minimum length of a password, `auth.passwordMinLength` (TRV-60). */
  minLength: number;
}>;

/**
 * The account settings (IHM-08, IHM-09, IHM-37): the password change; what to do when the
 * password is forgotten, the procedure of TRV-63, with no recovery by email; and the two
 * logouts, which erase the device's data.
 */
export function AccountScreen({ minLength }: AccountScreenProps): ReactNode {
  return (
    <div className="flex flex-col gap-8">
      <PageHeader title={sentence('interface.account')} />
      <Card title={sentence('interface.password')}>
        <PasswordForm action={changePasswordAction} minLength={minLength} />
      </Card>
      <Card title={sentence('interface.forgottenPassword')}>
        <p>{sentence('interface.forgottenPasswordProcedure')}</p>
      </Card>
      <Card title={sentence('interface.logout')}>
        <div className="flex flex-col gap-4">
          <p>{sentence('interface.logOutHint')}</p>
          <LogOutForms thisDevice={logOutThisDevice} allDevices={logOutAllDevices} />
        </div>
      </Card>
    </div>
  );
}
