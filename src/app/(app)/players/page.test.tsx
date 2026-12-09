import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase } from '@/lib/db';
import { guardScreen } from '@/lib/navigation';
import { DATABASE_TEST_TIMEOUT_MS, insertPlayer, leaguePlayerId } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import PlayersPage from './page';

const { getDb } = vi.hoisted(() => ({ getDb: vi.fn() }));
vi.mock(import('@/lib/db'), async (importOriginal) => ({ ...(await importOriginal()), getDb }));
vi.mock(import('@/lib/navigation'), async (importOriginal) => ({
  ...(await importOriginal()),
  guardScreen: vi.fn(),
}));
// The filter reads its address, which the router gives a page; these tests render
// the page outside the router, on an address without parameters.
vi.mock(import('next/navigation'), async (importOriginal) => {
  const navigation = await importOriginal();
  return { ...navigation, useSearchParams: () => new navigation.ReadonlyURLSearchParams() };
});

// Monday 23 November 2026, in the morning in Paris.
const NOW = toEpochMs(Date.UTC(2026, 10, 23, 9));
const NO_PARAMS = Promise.resolve({});

/** A device with an open session, at NOW. */
function signedIn(): void {
  const restoreClock = installFakeClock(fixedClock(NOW));
  onTestFinished(restoreClock);
  vi.mocked(guardScreen).mockResolvedValue({
    id: 4,
    device: 'Phone',
    openedAt: NOW,
    passwordStatus: 'chosen',
  });
}

describe('PlayersPage', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[JOU-28] [IHM-21] checks the session, then lists the players that the address asks for', async () => {
    signedIn();
    const database = await createTestDatabase();
    onTestFinished(database.close);
    await insertPlayer(database.db, { source: 'p04' });
    await insertPlayer(database.db, { source: 'p09' });
    getDb.mockResolvedValue({ ok: true, db: database.db });

    render(
      await PlayersPage({ params: NO_PARAMS, searchParams: Promise.resolve({ q: 'ashgrove' }) }),
    );

    expect(guardScreen).toHaveBeenCalledExactlyOnceWith('/players');
    expect(
      within(screen.getByRole('heading', { level: 1 })).getByRole('button', { name: 'Players' }),
    ).toBeVisible();
    expect(screen.getByRole('link', { name: 'Corwin Ashgrove' })).toHaveAttribute(
      'href',
      `/players/${leaguePlayerId('p04')}`,
    );
    expect(screen.queryByRole('link', { name: 'Soren Vail' })).not.toBeInTheDocument();
    expect(screen.getByRole('searchbox', { name: 'Search by name' })).toHaveValue('ashgrove');
  });

  it('[IHM-54] shows the empty state when no player is followed', async () => {
    signedIn();
    const database = await createTestDatabase();
    onTestFinished(database.close);
    getDb.mockResolvedValue({ ok: true, db: database.db });

    render(await PlayersPage({ params: NO_PARAMS, searchParams: NO_PARAMS }));

    expect(screen.getByRole('heading', { level: 2, name: 'No player followed yet' })).toBeVisible();
    expect(screen.getByRole('link', { name: 'Add a player' })).toHaveAttribute(
      'href',
      '/players/new',
    );
  });

  it('[IHM-21] fails the screen, for the error screen to show, on a server without a database', async () => {
    signedIn();
    getDb.mockResolvedValue({ ok: false, error: { kind: 'database-not-configured' } });

    await expect(PlayersPage({ params: NO_PARAMS, searchParams: NO_PARAMS })).rejects.toThrow(
      'The server cannot read the players: database-not-configured.',
    );
    expect(guardScreen).toHaveBeenCalledWith('/players');
  });
});
