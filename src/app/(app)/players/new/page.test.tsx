import { render, screen } from '@testing-library/react';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase } from '@/lib/db';
import { guardScreen } from '@/lib/navigation';
import { DATABASE_TEST_TIMEOUT_MS, insertUnmappedPlayer, setOwnerParam } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import AddPlayerPage from './page';

import type { Database } from '@/lib/db';

const { getDb } = vi.hoisted(() => ({ getDb: vi.fn() }));
vi.mock(import('@/lib/db'), async (importOriginal) => ({ ...(await importOriginal()), getDb }));
vi.mock(import('@/lib/navigation'), async (importOriginal) => ({
  ...(await importOriginal()),
  guardScreen: vi.fn(),
}));

// Monday 23 November 2026, in the morning in Paris.
const NOW = toEpochMs(Date.UTC(2026, 10, 23, 9));

/** A device with an open session, at NOW. */
function signedIn(): void {
  onTestFinished(installFakeClock(fixedClock(NOW)));
  vi.mocked(guardScreen).mockResolvedValue({
    id: 4,
    device: 'Phone',
    openedAt: NOW,
    passwordStatus: 'chosen',
  });
}

/** A database of the test's own, with two active players and one paused. */
async function twoActivePlayers(): Promise<Database> {
  const database = await createTestDatabase();
  onTestFinished(database.close);
  getDb.mockResolvedValue({ ok: true, db: database.db });
  await insertUnmappedPlayer(database.db, { displayName: 'Zeno Quarry' });
  await insertUnmappedPlayer(database.db, { displayName: 'Orrin Thistlewood' });
  await insertUnmappedPlayer(database.db, { displayName: 'Milo Farrow', status: 'paused' });
  return database.db;
}

describe('AddPlayerPage', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[JOU-01] [JOU-04] checks the session, then shows the criteria and the active players, a paused one left out', async () => {
    signedIn();
    await twoActivePlayers();

    render(await AddPlayerPage());

    expect(guardScreen).toHaveBeenCalledExactlyOnceWith('/players/new');
    expect(screen.getByRole('heading', { level: 1, name: 'Add a player' })).toBeVisible();
    expect(screen.getByRole('heading', { level: 2, name: 'Selection criteria' })).toBeVisible();
    expect(screen.getByText('2 of 30 active players')).toBeVisible();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('[JOU-04] [JOU-05] shows the full list with the maximum that the owner lowered', async () => {
    signedIn();
    const db = await twoActivePlayers();
    // The maximum never goes below the indicative minimum, so that the owner lowers it first.
    await setOwnerParam(db, 'players.indicativeMin', 2);
    await setOwnerParam(db, 'players.maxActive', 2);

    render(await AddPlayerPage());

    expect(screen.getByText('2 of 2 active players')).toBeVisible();
    expect(screen.getByRole('status')).toHaveTextContent(
      'The list already has 2 active players, the maximum: pause or withdraw an active player, or raise the maximum in the settings, knowing that more players use more quota.',
    );
  });

  it('[IHM-10] reads nothing for a device that the guard sends away', async () => {
    getDb.mockClear();
    vi.mocked(guardScreen).mockRejectedValue(new Error('Redirected to /log-in'));

    await expect(AddPlayerPage()).rejects.toThrow('Redirected to /log-in');
    expect(getDb).not.toHaveBeenCalled();
  });

  it('fails the screen, for the error screen to show, on a server without a database', async () => {
    signedIn();
    getDb.mockResolvedValue({ ok: false, error: { kind: 'database-not-configured' } });

    await expect(AddPlayerPage()).rejects.toThrow(
      'The server cannot read the active players: database-not-configured.',
    );
  });
});
