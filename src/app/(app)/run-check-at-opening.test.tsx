import { redirect } from 'next/navigation';
import { after } from 'next/server';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { requireSession } from '@/lib/auth';
import { logger } from '@/lib/log';
import { runCheckAtOpening } from '@/lib/tasks';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { RunCheckAtOpening } from './run-check-at-opening';

const { getDb } = vi.hoisted(() => ({ getDb: vi.fn() }));
vi.mock(import('next/server'), async (importOriginal) => ({
  ...(await importOriginal()),
  after: vi.fn(),
}));
vi.mock(import('@/lib/auth'), () => ({ requireSession: vi.fn() }));
vi.mock(import('@/lib/db'), () => ({ getDb }));
vi.mock(import('@/lib/log'), () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
// The record of the database's activity, which the screen guard of `@/lib/navigation` brings
// with the tables of the journal; the check records nothing.
vi.mock(import('@/lib/quotas'), () => ({ recordDatabaseActivity: vi.fn() }));
vi.mock(import('@/lib/tasks'), () => ({ runCheckAtOpening: vi.fn() }));

// The connection that the session check opened, which the run check reuses.
const DB = Object.freeze({ kind: 'the connection of the request' });
const OPENING = toEpochMs(Date.UTC(2026, 10, 30, 18));
const CHECK_FAILED = 'The run check at app opening failed: the next pass checks the runs.';
const NOT_STARTED = 'The run check at app opening was not started: the session check failed.';

/** A device with an open session, on a server whose database is configured. */
function signedIn(): void {
  vi.mocked(requireSession).mockResolvedValue({
    ok: true,
    value: { id: 4, device: 'Phone', openedAt: OPENING, passwordStatus: 'chosen' },
  });
  getDb.mockResolvedValue({ ok: true, db: DB });
}

/** Runs what the render left for after its answer. */
async function runAfterAnswer(): Promise<void> {
  for (const [task] of vi.mocked(after).mock.calls) {
    await (typeof task === 'function' ? task() : task);
  }
}

describe('RunCheckAtOpening', () => {
  beforeEach(() => {
    onTestFinished(installFakeClock(fixedClock(OPENING)));
    vi.mocked(runCheckAtOpening).mockResolvedValue({ ok: true, caughtUp: [] });
  });

  it('[TRV-31] [TRV-25] runs the check of an open session after the answer, at the instant it runs, and renders nothing', async () => {
    signedIn();

    expect(await RunCheckAtOpening()).toBeNull();
    expect(requireSession).toHaveBeenCalledWith('/');
    expect(runCheckAtOpening).not.toHaveBeenCalled();
    await runAfterAnswer();
    expect(runCheckAtOpening).toHaveBeenCalledExactlyOnceWith(DB, OPENING);
  });

  it('[TRV-65] starts no check and no pass for a request without an open session', async () => {
    vi.mocked(requireSession).mockResolvedValue({
      ok: false,
      error: { kind: 'log-in', redirect: '/log-in?next=%2F', ended: null },
    });

    expect(await RunCheckAtOpening()).toBeNull();
    expect({
      after: vi.mocked(after).mock.calls.length,
      db: getDb.mock.calls.length,
    }).toStrictEqual({ after: 0, db: 0 });
  });

  it('[TRV-31] starts no check while the database is not configured', async () => {
    signedIn();
    getDb.mockResolvedValue({ ok: false, error: { kind: 'database-not-configured' } });

    expect(await RunCheckAtOpening()).toBeNull();
    expect(after).not.toHaveBeenCalled();
  });

  it('[TRV-31] leaves a log line and the screen when the run check fails', async () => {
    signedIn();
    vi.mocked(runCheckAtOpening).mockRejectedValue(new Error('connection lost'));

    expect(await RunCheckAtOpening()).toBeNull();
    await runAfterAnswer();
    expect(logger.error).toHaveBeenCalledExactlyOnceWith(CHECK_FAILED, {
      error: new Error('connection lost'),
    });
  });

  it('[TRV-31] keeps the screen when the session check fails, and lets the errors that control the request through', async () => {
    vi.mocked(requireSession).mockRejectedValueOnce(new Error('session store down'));

    expect(await RunCheckAtOpening()).toBeNull();
    expect(logger.error).toHaveBeenCalledExactlyOnceWith(NOT_STARTED, {
      error: new Error('session store down'),
    });
    expect(after).not.toHaveBeenCalled();

    vi.mocked(requireSession).mockImplementationOnce(() => redirect('/log-in'));
    await expect(RunCheckAtOpening()).rejects.toThrow('NEXT_REDIRECT');
  });
});
