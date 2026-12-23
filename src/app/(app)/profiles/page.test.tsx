import { render, screen, within } from '@testing-library/react';
import { redirect } from 'next/navigation';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase } from '@/lib/db';
import { guardScreen } from '@/lib/navigation';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertEventType,
  insertPlayer,
  insertProfile,
  leaguePlayerId,
} from '@/lib/testing';
import { toEpochMs } from '@/lib/time';

import ProfilesPage from './page';

// The guard proves itself on a database of its own (screen-guard.test.ts): the page owns
// the path it passes, that it calls the guard first, and that a redirect of the guard stops it.
vi.mock(import('@/lib/navigation'), async (importOriginal) => ({
  ...(await importOriginal()),
  guardScreen: vi.fn(),
}));
const { getDb } = vi.hoisted(() => ({ getDb: vi.fn() }));
vi.mock(import('@/lib/db'), async (importOriginal) => ({ ...(await importOriginal()), getDb }));

const NO_PARAMS = Promise.resolve({});

/** A device with an open session. */
function signedIn(): void {
  vi.mocked(guardScreen).mockResolvedValue({
    id: 4,
    device: 'Phone',
    openedAt: toEpochMs(Date.UTC(2026, 10, 23, 9)),
    passwordStatus: 'chosen',
  });
}

describe('ProfilesPage', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[IHM-49] [CL-IHM-25] checks the session, then lists the profiles that the address filters, with the total', async () => {
    signedIn();
    const database = await createTestDatabase();
    onTestFinished(database.close);
    const { db } = database;
    await insertEventType(db);
    await insertPlayer(db, { source: 'p01' });
    await insertPlayer(db, { source: 'p04' });
    await insertProfile(db, { playerId: leaguePlayerId('p01') });
    await insertProfile(db, { playerId: leaguePlayerId('p04') });
    getDb.mockResolvedValue({ ok: true, db });

    const searchParams = Promise.resolve({ player: leaguePlayerId('p04') });
    render(await ProfilesPage({ params: NO_PARAMS, searchParams }));

    expect(guardScreen).toHaveBeenCalledExactlyOnceWith('/profiles');
    expect(vi.mocked(guardScreen).mock.invocationCallOrder[0]).toBeLessThan(
      getDb.mock.invocationCallOrder[0] ?? 0,
    );
    expect(
      within(screen.getByRole('heading', { level: 1 })).getByRole('button', { name: 'Profiles' }),
    ).toBeVisible();
    expect(
      screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent),
    ).toStrictEqual(['Corwin Ashgrove']);
    expect(screen.getByText('1 "Corwin Ashgrove" profile of 2')).toBeVisible();
  });

  it('fails the screen, for the error screen to show, on a server without a database', async () => {
    signedIn();
    getDb.mockResolvedValue({ ok: false, error: { kind: 'database-not-configured' } });

    await expect(ProfilesPage({ params: NO_PARAMS, searchParams: NO_PARAMS })).rejects.toThrow(
      'The server cannot read the profiles: database-not-configured.',
    );
  });

  it('stops at the redirect of the guard, before it reads anything', async () => {
    // The real guard is async: its redirect rejects the promise it returns.
    vi.mocked(guardScreen).mockImplementation(async () => {
      await Promise.resolve();
      redirect('/log-in?next=%2Fprofiles');
    });

    await expect(
      ProfilesPage({ params: NO_PARAMS, searchParams: NO_PARAMS }),
    ).rejects.toMatchObject({ digest: 'NEXT_REDIRECT;replace;/log-in?next=%2Fprofiles;307;' });
    expect(getDb).not.toHaveBeenCalled();
  });
});
