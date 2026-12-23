'use server';

import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';

import { changePassword, logOut, requireSession, SESSION_COOKIE_OPTIONS } from '@/lib/auth';
import { getDb } from '@/lib/db';
import { logger } from '@/lib/log';
import { paths } from '@/lib/navigation';
import { ERASE_DEVICE_DATA_COOKIE, ERASE_DEVICE_DATA_COOKIE_SECONDS } from '@/lib/offline';
import { getParam } from '@/lib/params';
import { formatInstant } from '@/lib/time';
import { formatCount, sentence } from '@/lib/wording';

import { CURRENT_PASSWORD_FIELD, NEW_PASSWORD_FIELD, passwordChangeInputOf } from './form-input';

import type { LogOutState, PasswordChangeState } from './form-input';
import type { LogOutScope, PasswordRefusal, ReadyError } from '@/lib/auth';
import type { EpochMs } from '@/lib/time';

/** The answer while the server cannot save a password, whose cause only the server log names (TRV-64). */
function notStored(cause: string): PasswordChangeState {
  logger.error('The password could not be changed.', { cause });
  return { message: sentence('interface.passwordNotStored') };
}

/**
 * Sends a device without an open session back to the account screen, whose guard sends it
 * to the login page with this screen to come back to (TRV-58): a Server Action is a
 * public endpoint, so it checks the session before it reads anything (module map section 1.5).
 */
async function requireOwner(): Promise<void> {
  const session = await requireSession(paths.account());
  if (!session.ok) {
    redirect(paths.account());
  }
}

/**
 * `state`, with the lockout of logins that ends at `until`, if one does, written in full in
 * the owner's zone: "Login locked until Wednesday 25 November 2026, 14:47 Paris time"
 * (TRV-61, CL-IHM-04).
 */
async function withLockout(
  until: EpochMs | null,
  state: PasswordChangeState,
): Promise<PasswordChangeState> {
  if (until === null) {
    return state;
  }
  const database = await getDb();
  if (!database.ok) {
    return notStored(database.error.kind);
  }
  const time = formatInstant(until, await getParam(database.db, 'display.timeZone'), 'full');
  return { ...state, message: sentence('interface.loginLockedUntil', { time }) };
}

/**
 * What the form shows of a refused change (IHM-09, TRV-60, TRV-61, CL-TRV-29): a new
 * password too short, with the minimum length; a wrong current password, and the lockout
 * that it may have started; while logins are locked, until when, the passwords unexamined;
 * or that the server cannot save it now. A session that ended meanwhile sends the device
 * back to the screen, whose guard asks for a login.
 */
async function refused(error: PasswordRefusal | ReadyError): Promise<PasswordChangeState> {
  switch (error.kind) {
    case 'too-short': {
      const k = formatCount(error.minLength);
      return { errors: { [NEW_PASSWORD_FIELD]: sentence('interface.passwordTooShort', { k }) } };
    }
    case 'wrong-password': {
      const errors = { [CURRENT_PASSWORD_FIELD]: sentence('interface.wrongPassword') };
      return withLockout(error.lockedUntil, { errors });
    }
    case 'locked': {
      return withLockout(error.lockedUntil, {});
    }
    case 'no-session': {
      return redirect(paths.account());
    }
    case 'password-already-chosen':
    case 'invalid-server-env':
    case 'database-not-configured':
    case 'initial-password-missing':
    case 'initial-password-too-short': {
      return notStored(error.kind);
    }
  }
}

/**
 * Changes the password, the current one required (IHM-09, TRV-60, CL-TRV-15): at least the
 * minimum length; every other session ends, and this device goes on in a session of its
 * own, which `changePassword` opens. The passwords travel in the body of the request, never
 * in an address, and reach neither the journal nor the log (IHM-10, TRV-64).
 */
export async function changePasswordAction(
  _previous: PasswordChangeState,
  formData: FormData,
): Promise<PasswordChangeState> {
  await requireOwner();
  const input = passwordChangeInputOf(formData);
  if (input === undefined) {
    return notStored('unreadable-form');
  }
  const changed = await changePassword({
    currentPassword: input[CURRENT_PASSWORD_FIELD],
    newPassword: input[NEW_PASSWORD_FIELD],
  });
  return changed.ok ? { saved: true } : refused(changed.error);
}

/**
 * Ends this device's session, or every session, `scope` (IHM-08, TRV-62), then opens the
 * login page, which has the device erase its copies of screens, its drafts and its storage
 * as it shows, after which Home opens (CL-IHM-10, CL-IHM-06, DSN-33). The logout removes the
 * session cookie only once the database has answered, so that a logout the server could not
 * make leaves the device logged in, with `interface.logOutNotDone`, and a database that throws
 * reaches the error boundary of the `(app)` group. Once the cookie is removed, the login
 * page's erase step would find no session to erase for, and an action that returned instead
 * would see its screen shown again without a session, whose guard sends the device to the
 * login page without the erasure. A session already gone leaves the device logged out all
 * the same.
 */
async function logOutOf(scope: LogOutScope): Promise<LogOutState> {
  await requireOwner();
  const ended = await logOut(scope);
  if (!ended.ok && ended.error.kind !== 'no-session') {
    logger.error('The session could not be ended.', { cause: ended.error.kind, scope });
    return { message: sentence('interface.logOutNotDone') };
  }
  const jar = await cookies();
  jar.set(ERASE_DEVICE_DATA_COOKIE, '1', {
    ...SESSION_COOKIE_OPTIONS,
    maxAge: ERASE_DEVICE_DATA_COOKIE_SECONDS,
  });
  redirect(paths.logIn(paths.home()));
}

/** "Log out": ends this device's session (IHM-08). */
export async function logOutThisDevice(): Promise<LogOutState> {
  return logOutOf('this-device');
}

/** "Log out of all devices": ends every session of the account, this one included (IHM-08). */
export async function logOutAllDevices(): Promise<LogOutState> {
  return logOutOf('all-devices');
}
