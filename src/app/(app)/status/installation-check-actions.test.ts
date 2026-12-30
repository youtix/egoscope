import { refresh } from 'next/cache';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { requireSession } from '@/lib/auth';
import { checkInstallation } from '@/lib/tasks';
import { toEpochMs } from '@/lib/time';

import { startInstallationCheck } from './installation-check-actions';

import type { InstallationCheck } from '@/lib/tasks';

vi.mock(import('@/lib/auth'), async (importOriginal) => ({
  ...(await importOriginal()),
  requireSession: vi.fn(),
}));
// The check itself proves its results in its own test (installation-check.test.ts).
vi.mock(import('@/lib/tasks'), async (importOriginal) => ({
  ...(await importOriginal()),
  checkInstallation: vi.fn(),
}));
vi.mock(import('next/cache'), async (importOriginal) => ({
  ...(await importOriginal()),
  refresh: vi.fn(),
}));

const AT = toEpochMs(Date.UTC(2026, 10, 25, 10));
const SESSION = { id: 4, device: 'Phone', openedAt: AT, passwordStatus: 'chosen' } as const;
const CHECK: InstallationCheck = {
  checkedAt: AT,
  services: [
    { service: 'database', result: 'success', problems: [] },
    {
      service: 'runtime_cache',
      result: 'failure',
      problems: ['The runtime cache does not keep what the app writes: run the check again later.'],
    },
  ],
};

describe('startInstallationCheck', () => {
  beforeEach(() => {
    vi.mocked(requireSession).mockReset().mockResolvedValue({ ok: true, value: SESSION });
    vi.mocked(checkInstallation).mockReset().mockResolvedValue(CHECK);
    vi.mocked(refresh).mockReset();
  });

  it('[TRV-47] answers what the check found, then has the screen read again for the wake plan that the check rewrote', async () => {
    const answer = await startInstallationCheck();

    expect(answer).toStrictEqual({ ok: true, check: CHECK });
    expect(checkInstallation).toHaveBeenCalledExactlyOnceWith();
    expect(refresh).toHaveBeenCalledOnce();
    expect(refresh).toHaveBeenCalledAfter(vi.mocked(checkInstallation));
  });

  it('[TRV-58] [IHM-10] sends a device without an open session to the login page, which returns to the status screen, and checks nothing', async () => {
    vi.mocked(requireSession).mockImplementation(async (path) => {
      await Promise.resolve();
      const redirect = `/log-in?next=${encodeURIComponent(path)}`;
      return { ok: false, error: { kind: 'log-in', redirect, ended: null } };
    });
    const digest: unknown = expect.stringContaining(';/log-in?next=%2Fstatus;');

    await expect(startInstallationCheck()).rejects.toMatchObject({ digest });

    expect(checkInstallation).not.toHaveBeenCalled();
  });

  it('[TRV-57] [TRV-58] sends an account on its initial password to the choice of a password, and checks nothing', async () => {
    vi.mocked(requireSession).mockResolvedValue({
      ok: false,
      error: { kind: 'choose-password', redirect: '/choose-password' },
    });
    const digest: unknown = expect.stringContaining(';/choose-password;');

    await expect(startInstallationCheck()).rejects.toMatchObject({ digest });

    expect(checkInstallation).not.toHaveBeenCalled();
  });

  it('[TRV-58] [TRV-64] answers its fixed message alone, and checks nothing, when a refused configuration keeps the session from being checked', async () => {
    vi.mocked(requireSession).mockResolvedValue({
      ok: false,
      error: { kind: 'invalid-server-env', variables: ['DATABASE_URL', 'BACKUP_GITHUB_TOKEN'] },
    });

    const answer = await startInstallationCheck();

    expect(answer).toStrictEqual({
      ok: false,
      message: 'The app cannot check the installation right now: try again in a few minutes.',
    });
    expect(checkInstallation).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });
});
