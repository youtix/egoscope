import { render, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase } from '@/lib/db';
import { setParam } from '@/lib/params';
import { DATABASE_TEST_TIMEOUT_MS } from '@/lib/testing';
import { toEpochMs } from '@/lib/time';

import AccountPage from './page';

import type { LogOutState, PasswordChangeState } from './form-input';
import type { Database, DatabaseResult } from '@/lib/db';

// The guard proves itself on a database of its own (screen-guard.test.ts): the page owns the
// path it passes, that it calls the guard first, and that a refusal of the guard stops it.
// The three Server Actions stand in for the real ones, which actions.test.ts proves: the page
// owns which action each of its forms sends, and the names of the fields it sends them.
const harness = vi.hoisted(() => ({
  getDb: vi.fn<() => Promise<DatabaseResult>>(),
  guardScreen: vi.fn(),
  changePasswordAction:
    vi.fn<(previous: PasswordChangeState, formData: FormData) => Promise<PasswordChangeState>>(),
  logOutThisDevice: vi.fn<() => Promise<LogOutState>>(),
  logOutAllDevices: vi.fn<() => Promise<LogOutState>>(),
}));
vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDb: harness.getDb,
}));
vi.mock(import('@/lib/navigation'), async (importOriginal) => ({
  ...(await importOriginal()),
  guardScreen: harness.guardScreen,
}));
vi.mock(import('./actions'), () => ({
  changePasswordAction: harness.changePasswordAction,
  logOutThisDevice: harness.logOutThisDevice,
  logOutAllDevices: harness.logOutAllDevices,
}));

const PROCEDURE =
  'If you forget your password, put a new initial password in INITIAL_PASSWORD, in the deployment configuration, and redeploy the app, as the installation guide describes. Then log in with that initial password and choose a new one. There is no recovery by email.';

/** A device with an open session, and a database of its own that the page reads. */
async function signedIn(): Promise<Database> {
  harness.guardScreen.mockResolvedValue({
    id: 4,
    device: 'Phone',
    openedAt: toEpochMs(Date.UTC(2026, 10, 23, 9)),
    passwordStatus: 'chosen',
  });
  const database = await createTestDatabase();
  onTestFinished(database.close);
  harness.getDb.mockResolvedValue({ ok: true, db: database.db });
  return database.db;
}

describe('AccountPage', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  beforeEach(() => {
    for (const stand of Object.values(harness)) {
      stand.mockReset();
    }
    vi.stubGlobal('indexedDB', new IDBFactory());
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
  });

  it('[IHM-09] [IHM-08] [IHM-37] checks the session, then shows the password change, the forgotten password and the logouts', async () => {
    await signedIn();

    render(await AccountPage());

    expect(harness.guardScreen).toHaveBeenCalledExactlyOnceWith('/settings/account');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Account');
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toStrictEqual([
      'Password',
      'Forgotten password',
      'Logout',
    ]);
    expect(screen.getByRole('button', { name: 'Log out' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Log out of all devices' })).toBeVisible();
  });

  it('[IHM-09] [TRV-60] states the minimum length in force, read from the parameters', async () => {
    const db = await signedIn();
    const saved = await db.transaction(async (tx) =>
      setParam(tx, { key: 'auth.passwordMinLength', value: 16, expectedVersion: 0 }),
    );
    expect(saved.ok).toBe(true);

    render(await AccountPage());

    expect(screen.getByLabelText('New password')).toHaveAccessibleDescription(
      'Use at least 16 characters. Saving a new password logs out every other device.',
    );
  });

  it('[IHM-09] [TRV-63] explains the reset of a forgotten password through the deployment configuration, and offers no recovery by email', async () => {
    await signedIn();

    render(await AccountPage());

    expect(screen.getByText(PROCEDURE)).toBeVisible();
    expect(screen.queryAllByRole('textbox')).toStrictEqual([]);
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  it('[IHM-09] [IHM-08] sends each form to its own action, the passwords under the names that the action reads', async () => {
    const user = userEvent.setup();
    await signedIn();
    harness.changePasswordAction.mockResolvedValue({ saved: true });
    harness.logOutThisDevice.mockResolvedValue({});
    harness.logOutAllDevices.mockResolvedValue({});
    render(await AccountPage());

    await user.type(screen.getByLabelText('Current password'), 'current-heron-lantern-moss');
    await user.type(screen.getByLabelText('New password'), 'chosen-meadow-violet-quartz');
    await user.click(screen.getByRole('button', { name: 'Save the password' }));
    // The logouts wait until the device has read its drafts, none here.
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Log out' })).toBeEnabled();
    });
    await user.click(screen.getByRole('button', { name: 'Log out' }));
    await user.click(screen.getByRole('button', { name: 'Log out of all devices' }));

    await waitFor(() => {
      expect(harness.logOutAllDevices).toHaveBeenCalledOnce();
    });
    expect(
      harness.changePasswordAction.mock.calls.map(([, formData]) => Object.fromEntries(formData)),
    ).toStrictEqual([
      { currentPassword: 'current-heron-lantern-moss', newPassword: 'chosen-meadow-violet-quartz' },
    ]);
    expect(harness.logOutThisDevice).toHaveBeenCalledOnce();
  });

  it('[TRV-58] reads nothing when the guard refuses the device', async () => {
    harness.guardScreen.mockRejectedValue(new Error('NEXT_REDIRECT'));

    await expect(AccountPage()).rejects.toThrow('NEXT_REDIRECT');
    expect(harness.getDb).not.toHaveBeenCalled();
  });

  it('[IHM-09] fails the screen, for the error screen to show, on a server without a database', async () => {
    await signedIn();
    harness.getDb.mockResolvedValue({ ok: false, error: { kind: 'database-not-configured' } });

    await expect(AccountPage()).rejects.toThrow(
      'The server cannot read the account settings: database-not-configured.',
    );
  });
});
