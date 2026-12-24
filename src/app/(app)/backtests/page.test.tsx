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
  leaguePlayerId,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import BacktestRequestsPage from './page';

const { getDb } = vi.hoisted(() => ({ getDb: vi.fn() }));
vi.mock(import('@/lib/db'), async (importOriginal) => ({ ...(await importOriginal()), getDb }));
vi.mock(import('@/lib/navigation'), async (importOriginal) => ({
  ...(await importOriginal()),
  guardScreen: vi.fn(),
}));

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

describe('BacktestRequestsPage', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[IHM-26] checks the session, then lists the requests of the status that the address asks for', async () => {
    signedIn();
    const database = await createTestDatabase();
    onTestFinished(database.close);
    await insertEventType(database.db);
    await insertPlayer(database.db, { source: 'p04' });
    await insertPlayer(database.db, { source: 'p09' });
    const toDo = await insertRequest(database.db, { playerId: leaguePlayerId('p04') });
    await insertRequest(database.db, {
      playerId: leaguePlayerId('p09'),
      overrides: { status: 'imported', importedAt: new Date(NOW) },
    });
    getDb.mockResolvedValue({ ok: true, db: database.db });

    render(await BacktestRequestsPage({ params: NO_PARAMS, searchParams: NO_PARAMS }));

    expect(guardScreen).toHaveBeenCalledExactlyOnceWith('/backtests');
    expect(screen.getByRole('heading', { level: 1 })).toHaveAccessibleName('Backtest requests');
    expect(screen.getByRole('link', { name: 'Corwin Ashgrove' })).toHaveAttribute(
      'href',
      `/backtests/${String(toDo.id)}`,
    );
    expect(screen.queryByRole('link', { name: 'Soren Vail' })).not.toBeInTheDocument();
  });

  it('[IHM-26] [IHM-18] lists the requests of the status that the address names instead', async () => {
    signedIn();
    const database = await createTestDatabase();
    onTestFinished(database.close);
    await insertEventType(database.db);
    await insertPlayer(database.db, { source: 'p04' });
    await insertPlayer(database.db, { source: 'p09' });
    await insertRequest(database.db, { playerId: leaguePlayerId('p04') });
    const imported = await insertRequest(database.db, {
      playerId: leaguePlayerId('p09'),
      overrides: { status: 'imported', importedAt: new Date(NOW) },
    });
    getDb.mockResolvedValue({ ok: true, db: database.db });

    render(
      await BacktestRequestsPage({
        params: NO_PARAMS,
        searchParams: Promise.resolve({ status: 'imported' }),
      }),
    );

    expect(screen.getByRole('link', { name: 'Soren Vail' })).toHaveAttribute(
      'href',
      `/backtests/${String(imported.id)}`,
    );
    expect(screen.queryByRole('link', { name: 'Corwin Ashgrove' })).not.toBeInTheDocument();
  });

  it('[IHM-18] [IHM-56] says that a page past the last one is empty, and links to the first page of the status', async () => {
    signedIn();
    const database = await createTestDatabase();
    onTestFinished(database.close);
    await insertEventType(database.db);
    await insertPlayer(database.db, { source: 'p09' });
    await insertRequest(database.db, {
      playerId: leaguePlayerId('p09'),
      overrides: { status: 'imported', importedAt: new Date(NOW) },
    });
    getDb.mockResolvedValue({ ok: true, db: database.db });

    render(
      await BacktestRequestsPage({
        params: NO_PARAMS,
        searchParams: Promise.resolve({ status: 'imported', page: '9' }),
      }),
    );

    expect(
      screen.getByRole('heading', { level: 2, name: 'This page has no request' }),
    ).toBeVisible();
    expect(screen.getByRole('link', { name: 'Go to the first page' })).toHaveAttribute(
      'href',
      '/backtests?status=imported&page=1',
    );
    expect(screen.queryByRole('link', { name: 'Soren Vail' })).not.toBeInTheDocument();
  });

  it('[IHM-56] shows the empty state of the requests to do when there is none', async () => {
    signedIn();
    const database = await createTestDatabase();
    onTestFinished(database.close);
    getDb.mockResolvedValue({ ok: true, db: database.db });

    render(await BacktestRequestsPage({ params: NO_PARAMS, searchParams: NO_PARAMS }));

    expect(screen.getByRole('heading', { level: 2, name: 'No request to do' })).toBeVisible();
  });

  it('[IHM-26] fails the screen, for the error screen to show, on a server without a database', async () => {
    signedIn();
    getDb.mockResolvedValue({ ok: false, error: { kind: 'database-not-configured' } });

    await expect(
      BacktestRequestsPage({ params: NO_PARAMS, searchParams: NO_PARAMS }),
    ).rejects.toThrow('The server cannot read the backtest requests: database-not-configured.');
    expect(guardScreen).toHaveBeenCalledWith('/backtests');
  });

  it('[IHM-10] sends a device without a session to the login page, which returns to the requests, and reads nothing', async () => {
    getDb.mockClear();
    vi.mocked(guardScreen).mockImplementation(async () => {
      await Promise.resolve();
      redirect('/log-in?next=%2Fbacktests');
    });

    await expect(
      BacktestRequestsPage({ params: NO_PARAMS, searchParams: NO_PARAMS }),
    ).rejects.toMatchObject({
      digest: 'NEXT_REDIRECT;replace;/log-in?next=%2Fbacktests;307;',
    });
    expect(guardScreen).toHaveBeenCalledWith('/backtests');
    expect(getDb).not.toHaveBeenCalled();
  });
});
