import { render, screen } from '@testing-library/react';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase } from '@/lib/db';
import { guardScreen } from '@/lib/navigation';
import { createFakeStatsSource, statsSource } from '@/lib/stats-source';
import {
  applySeed,
  DATABASE_TEST_TIMEOUT_MS,
  insertUnmappedPlayer,
  setOwnerParam,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import AddPlayerPage from './page';

import type { Database } from '@/lib/db';

const { getDb } = vi.hoisted(() => ({ getDb: vi.fn() }));
vi.mock(import('@/lib/db'), async (importOriginal) => ({ ...(await importOriginal()), getDb }));
vi.mock(import('@/lib/navigation'), async (importOriginal) => ({
  ...(await importOriginal()),
  guardScreen: vi.fn(),
}));

vi.mock(import('@/lib/stats-source'), async (importOriginal) => ({
  ...(await importOriginal()),
  statsSource: vi.fn(),
}));
// The client router, which no test mounts, names one visit of the screen.
vi.mock(import('next/navigation'), async (importOriginal) => ({
  ...(await importOriginal()),
  useRouter: vi.fn().mockReturnValue({ bfcacheId: '_b_1_' }),
}));

const LOADING =
  "The stats source's player directory is still loading. Candidates appear once it is ready.";

// Monday 23 November 2026, in the morning in Paris.
const NOW = toEpochMs(Date.UTC(2026, 10, 23, 9));

/** A device with an open session, at NOW, on a server whose statistics source is the fake. */
function signedIn(): void {
  onTestFinished(installFakeClock(fixedClock(NOW)));
  vi.mocked(statsSource).mockReturnValue({ ok: true, source: createFakeStatsSource() });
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
    expect(screen.queryByText(/^The list already has/u)).not.toBeInTheDocument();
  });

  it('[IHM-66] [CL-STA-29] says that the directory is loading until its read has finished, also without a statistics source', async () => {
    signedIn();
    await twoActivePlayers();

    const { unmount } = render(await AddPlayerPage());
    expect(screen.getByText(LOADING)).toBeVisible();
    expect(screen.getAllByRole('option')).toHaveLength(1);
    unmount();

    vi.mocked(statsSource).mockReturnValue({ ok: false, error: { kind: 'not_configured' } });
    render(await AddPlayerPage());
    expect(screen.getByText(LOADING)).toBeVisible();
  });

  it('[IHM-66] [JOU-08] offers the current teams and no loading notice once the read has finished', async () => {
    signedIn();
    const db = await twoActivePlayers();
    await applySeed(db, { scenarios: ['own-directory-identity'], instance: '188785e9f1' });

    render(await AddPlayerPage());

    expect(screen.queryByText(LOADING)).not.toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Granite Falls Bison' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Find the candidates' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Add this player' })).toBeEnabled();
  });

  it('[JOU-04] [JOU-05] shows the full list with the maximum that the owner lowered', async () => {
    signedIn();
    const db = await twoActivePlayers();
    // The maximum never goes below the indicative minimum, so that the owner lowers it first.
    await setOwnerParam(db, 'players.indicativeMin', 2);
    await setOwnerParam(db, 'players.maxActive', 2);

    render(await AddPlayerPage());

    expect(screen.getByText('2 of 2 active players')).toBeVisible();
    expect(
      screen.getByText(
        'The list already has 2 active players, the maximum: pause or withdraw an active player, or raise the maximum in the settings, knowing that more players use more quota.',
      ),
    ).toBeVisible();
    // The maximum may have changed in another tab: the save judges it.
    expect(screen.getByRole('button', { name: 'Add this player' })).toBeEnabled();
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
