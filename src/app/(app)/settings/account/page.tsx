import { getDb } from '@/lib/db';
import { guardScreen, paths } from '@/lib/navigation';
import { getParam } from '@/lib/params';

import { AccountScreen } from './account-screen';

import type { ReactNode } from 'react';

/**
 * /settings/account, the account settings (module map section 3.3; IHM-08, IHM-09): the
 * password change, which states the minimum length read once the session is checked, the
 * procedure for a forgotten password and the two logouts. A server without a database is a
 * deployment fault, which the error screen shows.
 */
export default async function AccountPage(): Promise<ReactNode> {
  await guardScreen(paths.account());
  const database = await getDb();
  if (!database.ok) {
    throw new Error(`The server cannot read the account settings: ${database.error.kind}.`);
  }
  return <AccountScreen minLength={await getParam(database.db, 'auth.passwordMinLength')} />;
}
