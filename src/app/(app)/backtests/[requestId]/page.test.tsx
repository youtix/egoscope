import { render, screen } from '@testing-library/react';
import { redirect } from 'next/navigation';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase } from '@/lib/db';
import { guardScreen } from '@/lib/navigation';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertEventType,
  insertPlayer,
  insertRequest,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import RequestPage from './page';

// The guard proves itself on a database of its own (screen-guard.test.ts): the page owns
// the path it passes, that it calls the guard first, and that a redirect of the guard stops it.
vi.mock(import('@/lib/navigation'), async (importOriginal) => ({
  ...(await importOriginal()),
  guardScreen: vi.fn(),
}));
const { getDb } = vi.hoisted(() => ({ getDb: vi.fn() }));
vi.mock(import('@/lib/db'), async (importOriginal) => ({ ...(await importOriginal()), getDb }));
vi.mock(import('./prompt-block-actions'), () => ({ recordPromptCopiedAction: vi.fn() }));

const AT = toEpochMs(Date.UTC(2026, 10, 23, 9));
const NOT_FOUND = 'NEXT_HTTP_ERROR_FALLBACK;404';

/** The page of the request that the address segment `requestId` names. */
const pageOf = async (requestId: string) => RequestPage({ params: Promise.resolve({ requestId }) });

/** A device with an open session. */
function signedIn(): void {
  vi.mocked(guardScreen).mockResolvedValue({
    id: 4,
    device: 'Phone',
    openedAt: AT,
    passwordStatus: 'chosen',
  });
}

describe('RequestPage', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[IHM-27] checks the session with the path of the request, then shows its prompt block', async () => {
    onTestFinished(installFakeClock(fixedClock(AT)));
    signedIn();
    const database = await createTestDatabase();
    onTestFinished(database.close);
    getDb.mockResolvedValue({ ok: true, db: database.db });
    const player = await insertPlayer(database.db);
    await insertEventType(database.db);
    const request = await insertRequest(database.db, { playerId: player.id });

    render(await pageOf(String(request.id)));

    expect(guardScreen).toHaveBeenCalledExactlyOnceWith(`/backtests/${String(request.id)}`);
    expect(screen.getByRole('heading', { level: 1, name: 'Request' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Copy prompt' })).toBeVisible();
  });

  it('[CL-IHM-19] is a missing page for an address that names no request, before any guard or read', async () => {
    signedIn();

    await expect(pageOf('abc')).rejects.toMatchObject({ digest: NOT_FOUND });

    expect(guardScreen).not.toHaveBeenCalled();
    expect(getDb).not.toHaveBeenCalled();
  });

  it('stops at the redirect of the guard, before it reads anything', async () => {
    // The real guard is async: its redirect rejects the promise it returns.
    vi.mocked(guardScreen).mockImplementation(async () => {
      await Promise.resolve();
      redirect('/log-in?next=%2Fbacktests%2F7');
    });

    await expect(pageOf('7')).rejects.toMatchObject({
      digest: 'NEXT_REDIRECT;replace;/log-in?next=%2Fbacktests%2F7;307;',
    });
    expect(getDb).not.toHaveBeenCalled();
  });
});
