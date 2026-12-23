import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase } from '@/lib/db';
import { DATABASE_TEST_TIMEOUT_MS } from '@/lib/testing';
import { toEpochMs } from '@/lib/time';

import { changePasswordAction, logOutAllDevices, logOutThisDevice } from './actions';
import { NOTHING_SENT } from './form-input';

import type { changePassword, logOut, requireSession } from '@/lib/auth';
import type { DatabaseResult } from '@/lib/db';

// The session check and the two operations of the account, which the tests of `@/lib/auth`
// prove on a database of their own: the actions own the order of their checks, what they
// pass on, and how they show each answer. The database behind `getDb()` gives the owner's
// zone of a lockout, and the log what the server writes.
const harness = vi.hoisted(() => ({
  requireSession: vi.fn<typeof requireSession>(),
  changePassword: vi.fn<typeof changePassword>(),
  logOut: vi.fn<typeof logOut>(),
  getDb: vi.fn<() => Promise<DatabaseResult>>(),
  logError: vi.fn(),
  setCookie: vi.fn<(name: string, value: string, options: object) => void>(),
}));

/** What `redirect()` throws in these tests: the address it sends the device to. */
class Redirected extends Error {
  readonly to: string;

  constructor(to: string) {
    super(`Redirected to ${to}`);
    this.to = to;
  }
}

vi.mock(import('@/lib/auth'), async (importOriginal) => ({
  ...(await importOriginal()),
  requireSession: harness.requireSession,
  changePassword: harness.changePassword,
  logOut: harness.logOut,
}));
vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDb: harness.getDb,
}));
vi.mock(import('@/lib/log'), async (importOriginal) => {
  const original = await importOriginal();
  return { ...original, logger: { ...original.logger, error: harness.logError } };
});
// The cookies of one request, whose every cookie set the answer would carry.
vi.mock(import('next/headers'), async (importOriginal) => ({
  ...(await importOriginal()),
  cookies: async () => {
    const server = await import('next/server');
    const incoming = new server.NextRequest('https://egoscope.test/').cookies;
    const outgoing = new server.NextResponse().cookies;
    const set = (...args: Parameters<typeof harness.setCookie>) => {
      harness.setCookie(...args);
      return outgoing;
    };
    return Object.assign(incoming, { set, delete: outgoing.delete.bind(outgoing) });
  },
}));
vi.mock(import('next/navigation'), async (importOriginal) => ({
  ...(await importOriginal()),
  redirect: (to: string) => {
    throw new Redirected(to);
  },
}));

const CURRENT = 'current-heron-lantern-moss';
const CHOSEN = 'chosen-meadow-violet-quartz';
const ACCOUNT = '/settings/account';
// The login page that a logout opens, Home to follow.
const LOG_IN_THEN_HOME = '/log-in?next=%2F';
// The cookie by which the login page has the device erase its data as it shows, for five minutes.
const ERASE_COOKIE = [
  '__Host-egoscope-erase',
  '1',
  { httpOnly: true, secure: true, sameSite: 'lax', path: '/', maxAge: 300 },
];
const NOT_STORED = 'The app cannot save your password right now: try again in a few minutes.';
const WRONG = 'This password is wrong: type it again.';
// Wednesday 25 November 2026, 13:47 UTC: 14:47 in Paris, the zone of a fresh installation.
const LOCKED_UNTIL = toEpochMs(Date.UTC(2026, 10, 25, 13, 47));
const LOCKED_NOTICE = 'Login locked until Wednesday 25 November 2026, 14:47 Paris time';
const NOT_CONFIGURED = { kind: 'database-not-configured' } as const;

/** The password form with these fields. */
function form(fields: Readonly<Record<string, string>>): FormData {
  const formData = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    formData.set(name, value);
  }
  return formData;
}

const typed = () => form({ currentPassword: CURRENT, newPassword: CHOSEN });

describe('the actions of the account settings', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  beforeEach(async () => {
    for (const stand of Object.values(harness)) {
      stand.mockReset();
    }
    const database = await createTestDatabase();
    onTestFinished(database.close);
    harness.getDb.mockResolvedValue({ ok: true, db: database.db });
    harness.requireSession.mockResolvedValue({
      ok: true,
      value: {
        id: 4,
        device: 'Phone',
        openedAt: toEpochMs(Date.UTC(2026, 10, 23, 9)),
        passwordStatus: 'chosen',
      },
    });
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[IHM-09] [TRV-58] checks the session before it reads the form, and sends a device without one back to the screen', async () => {
    harness.requireSession.mockResolvedValue({
      ok: false,
      error: { kind: 'log-in', redirect: '/log-in?next=%2Fsettings%2Faccount', ended: null },
    });

    const unreadable = form({});
    await expect(changePasswordAction(NOTHING_SENT, unreadable)).rejects.toHaveProperty(
      'to',
      ACCOUNT,
    );
    await expect(logOutThisDevice()).rejects.toHaveProperty('to', ACCOUNT);
    await expect(logOutAllDevices()).rejects.toHaveProperty('to', ACCOUNT);

    expect({
      checked: harness.requireSession.mock.calls,
      changes: harness.changePassword.mock.calls,
      logouts: harness.logOut.mock.calls,
    }).toStrictEqual({ checked: [[ACCOUNT], [ACCOUNT], [ACCOUNT]], changes: [], logouts: [] });
  });

  it('[IHM-09] [TRV-60] changes the password with the current one and the new one, as typed', async () => {
    harness.changePassword.mockResolvedValue({ ok: true, value: undefined });

    await expect(changePasswordAction(NOTHING_SENT, typed())).resolves.toStrictEqual({
      saved: true,
    });

    expect(harness.changePassword.mock.calls).toStrictEqual([
      [{ currentPassword: CURRENT, newPassword: CHOSEN }],
    ]);
  });

  it('[IHM-09] [TRV-60] refuses a new password too short beside its field, with the minimum length in force', async () => {
    // A minimum raised above the default of 12, which the refusal states as `changePassword` judged it.
    harness.changePassword.mockResolvedValue({
      ok: false,
      error: { kind: 'too-short', minLength: 16 },
    });

    await expect(changePasswordAction(NOTHING_SENT, typed())).resolves.toStrictEqual({
      errors: { newPassword: 'This password is too short: use at least 16 characters.' },
    });
  });

  it('[IHM-09] [TRV-61] [CL-TRV-29] refuses a wrong current password beside its field', async () => {
    harness.changePassword.mockResolvedValue({
      ok: false,
      error: { kind: 'wrong-password', lockedUntil: null },
    });

    await expect(changePasswordAction(NOTHING_SENT, typed())).resolves.toStrictEqual({
      errors: { currentPassword: WRONG },
    });
  });

  it('[IHM-09] [TRV-61] [CL-IHM-04] tells the lockout that a wrong current password started, until when, in the owner zone', async () => {
    harness.changePassword.mockResolvedValue({
      ok: false,
      error: { kind: 'wrong-password', lockedUntil: LOCKED_UNTIL },
    });

    await expect(changePasswordAction(NOTHING_SENT, typed())).resolves.toStrictEqual({
      errors: { currentPassword: WRONG },
      message: LOCKED_NOTICE,
    });
  });

  it('[IHM-09] [TRV-61] tells a lockout in progress, until when, on the whole form', async () => {
    harness.changePassword.mockResolvedValue({
      ok: false,
      error: { kind: 'locked', lockedUntil: LOCKED_UNTIL },
    });

    await expect(changePasswordAction(NOTHING_SENT, typed())).resolves.toStrictEqual({
      message: LOCKED_NOTICE,
    });
  });

  it('[IHM-09] says that the password cannot be saved when the zone of a lockout cannot be read', async () => {
    harness.changePassword.mockResolvedValue({
      ok: false,
      error: { kind: 'locked', lockedUntil: LOCKED_UNTIL },
    });
    harness.getDb.mockResolvedValue({ ok: false, error: NOT_CONFIGURED });

    await expect(changePasswordAction(NOTHING_SENT, typed())).resolves.toStrictEqual({
      message: NOT_STORED,
    });
  });

  it('[IHM-09] [TRV-58] sends a device whose session ended meanwhile back to the screen', async () => {
    harness.changePassword.mockResolvedValue({ ok: false, error: { kind: 'no-session' } });

    await expect(changePasswordAction(NOTHING_SENT, typed())).rejects.toHaveProperty('to', ACCOUNT);
  });

  it('[IHM-09] [TRV-64] says that the server cannot save the password now, and logs why without any password', async () => {
    harness.changePassword
      .mockResolvedValueOnce({ ok: false, error: NOT_CONFIGURED })
      .mockResolvedValueOnce({ ok: false, error: { kind: 'password-already-chosen' } });

    await expect(changePasswordAction(NOTHING_SENT, typed())).resolves.toStrictEqual({
      message: NOT_STORED,
    });
    await expect(changePasswordAction(NOTHING_SENT, typed())).resolves.toStrictEqual({
      message: NOT_STORED,
    });

    expect(harness.logError.mock.calls).toStrictEqual([
      ['The password could not be changed.', { cause: 'database-not-configured' }],
      ['The password could not be changed.', { cause: 'password-already-chosen' }],
    ]);
  });

  it('[IHM-09] refuses a form that no screen sends before it changes anything', async () => {
    const missingCurrent = form({ newPassword: CHOSEN });

    await expect(changePasswordAction(NOTHING_SENT, missingCurrent)).resolves.toStrictEqual({
      message: NOT_STORED,
    });

    expect(harness.changePassword).not.toHaveBeenCalled();
  });

  it('[IHM-08] [TRV-62] [DSN-33] ends this session for "Log out" and every session for "Log out of all devices", then opens the login page, which has the device erase its data', async () => {
    harness.logOut.mockResolvedValue({ ok: true, value: undefined });

    await expect(logOutThisDevice()).rejects.toHaveProperty('to', LOG_IN_THEN_HOME);
    await expect(logOutAllDevices()).rejects.toHaveProperty('to', LOG_IN_THEN_HOME);

    expect({
      scopes: harness.logOut.mock.calls,
      cookies: harness.setCookie.mock.calls,
    }).toStrictEqual({
      scopes: [['this-device'], ['all-devices']],
      cookies: [ERASE_COOKIE, ERASE_COOKIE],
    });
  });

  it('[IHM-08] leaves a device whose session was already gone logged out all the same, its data erased', async () => {
    harness.logOut.mockResolvedValue({ ok: false, error: { kind: 'no-session' } });

    await expect(logOutThisDevice()).rejects.toHaveProperty('to', LOG_IN_THEN_HOME);

    expect(harness.setCookie.mock.calls).toStrictEqual([ERASE_COOKIE]);
  });

  it.each(['this-device', 'all-devices'] as const)(
    '[IHM-08] [TRV-64] says that the server could not log the owner out of %s, and logs why',
    async (scope) => {
      harness.logOut.mockResolvedValue({ ok: false, error: NOT_CONFIGURED });

      await expect(
        scope === 'this-device' ? logOutThisDevice() : logOutAllDevices(),
      ).resolves.toStrictEqual({
        message: 'The app cannot log you out right now: try again in a few minutes.',
      });

      expect({
        logged: harness.logError.mock.calls,
        cookies: harness.setCookie.mock.calls,
      }).toStrictEqual({
        logged: [['The session could not be ended.', { cause: 'database-not-configured', scope }]],
        cookies: [],
      });
    },
  );

  it('[IHM-08] [TRV-62] lets a database failure reach the error boundary: no cookie set, nothing logged, no redirect', async () => {
    const dropped = new Error('Connection terminated unexpectedly');
    harness.logOut.mockRejectedValue(dropped);

    await expect(logOutThisDevice()).rejects.toBe(dropped);
    await expect(logOutAllDevices()).rejects.toBe(dropped);

    expect({
      logged: harness.logError.mock.calls,
      cookies: harness.setCookie.mock.calls,
    }).toStrictEqual({ logged: [], cookies: [] });
  });
});
