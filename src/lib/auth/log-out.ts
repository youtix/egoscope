import 'server-only';

import { record } from '@/lib/journal';
import { err, ok } from '@/lib/result';

import { lockedAccount, readyDatabase } from './account';
import { clearSessionCookie, readSessionCookie } from './session-cookie';
import { endAllSessions, endSession, sessionState } from './sessions';

import type { ReadyError } from './account';
import type { Transaction } from '@/lib/db';
import type { Result } from '@/lib/result';

/** Which sessions a logout ends: this device's, or every device's (TRV-62, IHM-08). */
export type LogOutScope = 'this-device' | 'all-devices';

const NO_SESSION = { kind: 'no-session' } as const;

/**
 * Ends the open session of the cookie `value` in `tx`, or every session, journaled (IHM-08).
 * The account's row is locked first, as logins and password changes lock it before they
 * touch a session row, so that two endings at once take turns instead of deadlocking.
 */
async function endIn(tx: Transaction, value: string, scope: LogOutScope) {
  await lockedAccount(tx);
  const state = await sessionState(tx, value);
  if (state.state !== 'open') {
    return err(NO_SESSION);
  }
  if (scope === 'all-devices') {
    await endAllSessions(tx, 'logged_out');
    await record(tx, { messageKey: 'logged_out_everywhere' });
  } else {
    await endSession(tx, state.session.id);
  }
  return ok(undefined);
}

/**
 * Logs out this device, or every device (TRV-62, IHM-08, DSN-33, CL-IHM-10): the sessions
 * end in the database first, and the session cookie is removed only once the transaction has
 * returned, its commit included. The ended sessions answer `logged_out` to their devices at
 * their next contact. A cookie that names no open session is removed too, since the database
 * has then said that nothing is left to keep. When the database is not ready the cookie stays
 * and the error is returned; a database that throws is not caught, so the cookie stays and the
 * session remains open on the server, which the device may try to end again: removing the
 * cookie first would leave a session open that its device can no longer end or erase for.
 */
export async function logOut(
  scope: LogOutScope,
): Promise<Result<void, Readonly<{ kind: 'no-session' }> | ReadyError>> {
  const value = await readSessionCookie();
  if (value === undefined) {
    return err(NO_SESSION);
  }
  const ready = await readyDatabase();
  if (!ready.ok) {
    return ready;
  }
  const outcome = await ready.value.transaction(async (tx) => endIn(tx, value, scope));
  await clearSessionCookie();
  return outcome;
}
