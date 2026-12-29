import { render, screen } from '@testing-library/react';
import { redirect } from 'next/navigation';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase } from '@/lib/db';
import { DATABASE_TEST_TIMEOUT_MS, insertEventType } from '@/lib/testing';
import { toEpochMs } from '@/lib/time';

import MergePage from './page';

import type { Database, DatabaseResult } from '@/lib/db';

// The guard proves itself on a database of its own (screen-guard.test.ts): the page owns the
// path it passes, that it calls the guard first, and that a refusal of the guard stops it.
// The Server Actions stand in for the real ones, which actions.test.ts and
// save-actions.test.ts prove.
const harness = vi.hoisted(() => ({
  getDb: vi.fn<() => Promise<DatabaseResult>>(),
  guardScreen: vi.fn(),
}));
vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDb: harness.getDb,
}));
vi.mock(import('@/lib/navigation'), async (importOriginal) => ({
  ...(await importOriginal()),
  guardScreen: harness.guardScreen,
}));
vi.mock(import('./actions'), () => ({ chooseTypes: vi.fn() }));
vi.mock(import('./save-actions'), () => ({ saveMerge: vi.fn() }));

const NO_PARAMS = Promise.resolve({});
const RIFT = { id: 'locker-room-rift', name: 'Locker room rift' };
const FEUD = { id: 'public-feud', name: 'Public feud' };

/** A database of the test's own, without a validated type. */
async function emptyDatabase(): Promise<Database> {
  const database = await createTestDatabase();
  onTestFinished(database.close);
  return database.db;
}

/** A device with an open session, and a database of its own with two validated types. */
async function signedIn(): Promise<void> {
  harness.guardScreen.mockResolvedValue({
    id: 4,
    device: 'Phone',
    openedAt: toEpochMs(Date.UTC(2026, 11, 23, 9)),
    passwordStatus: 'chosen',
  });
  const db = await emptyDatabase();
  harness.getDb.mockResolvedValue({ ok: true, db });
  await insertEventType(db, RIFT);
  await insertEventType(db, FEUD);
}

/** The page rendered with the address's `searchParams`. */
async function renderPage(
  searchParams: Promise<Record<string, string | string[] | undefined>> = NO_PARAMS,
): Promise<void> {
  render(await MergePage({ params: NO_PARAMS, searchParams }));
}

describe('MergePage', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[TAX-27] checks the session, then shows the first step with the validated types and nothing ticked', async () => {
    await signedIn();

    await renderPage();

    expect(harness.guardScreen).toHaveBeenCalledExactlyOnceWith('/types/merge');
    expect(screen.getByRole('heading', { level: 1, name: 'Merge' })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: RIFT.name })).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: FEUD.name })).not.toBeChecked();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('[TAX-27] shows the chosen types that the search parameters name', async () => {
    await signedIn();

    await renderPage(Promise.resolve({ type: [FEUD.id, RIFT.id], survivor: FEUD.id }));

    expect(screen.getByRole('heading', { level: 2, name: 'Chosen types' })).toBeInTheDocument();
    expect(screen.getAllByRole('link').map((link) => link.getAttribute('href'))).toStrictEqual([
      '/types/public-feud',
      '/types/locker-room-rift',
      '/types/merge',
    ]);
    for (const { name } of [FEUD, RIFT]) {
      expect(screen.queryByRole('checkbox', { name })).not.toBeInTheDocument();
    }
  });

  it('[TAX-27] keeps the chosen types while the address names the same choice, and shows the first step once it names none', async () => {
    await signedIn();
    const choice = { type: [FEUD.id, RIFT.id], survivor: FEUD.id };
    const { rerender } = render(
      await MergePage({ params: NO_PARAMS, searchParams: Promise.resolve(choice) }),
    );
    harness.getDb.mockResolvedValue({ ok: true, db: await emptyDatabase() });

    rerender(await MergePage({ params: NO_PARAMS, searchParams: Promise.resolve(choice) }));
    expect(screen.getByRole('heading', { level: 2, name: 'Chosen types' })).toBeInTheDocument();

    rerender(await MergePage({ params: NO_PARAMS, searchParams: NO_PARAMS }));
    expect(
      screen.getByRole('heading', { level: 2, name: 'No types to merge' }),
    ).toBeInTheDocument();
  });

  it('[TAX-27] shows the first step again, with its reason, for search parameters that do not hold', async () => {
    await signedIn();

    await renderPage(Promise.resolve({ type: [FEUD.id, RIFT.id] }));

    expect(screen.getByRole('alert')).toHaveTextContent(
      'Choose the surviving type among the types to merge.',
    );
    expect(screen.getByRole('checkbox', { name: FEUD.name })).toBeChecked();
  });

  it('[TRV-58] reads nothing when the guard refuses the device', async () => {
    // The real guard is async: its redirect rejects the promise it returns.
    harness.guardScreen.mockImplementation(async () => {
      await Promise.resolve();
      redirect('/log-in?next=%2Ftypes%2Fmerge');
    });

    await expect(MergePage({ params: NO_PARAMS, searchParams: NO_PARAMS })).rejects.toMatchObject({
      digest: 'NEXT_REDIRECT;replace;/log-in?next=%2Ftypes%2Fmerge;307;',
    });
    expect(harness.getDb).not.toHaveBeenCalled();
  });

  it('[TAX-27] fails the screen, for the error screen to show, on a server without a database', async () => {
    harness.guardScreen.mockResolvedValue({});
    harness.getDb.mockResolvedValue({ ok: false, error: { kind: 'database-not-configured' } });

    await expect(MergePage({ params: NO_PARAMS, searchParams: NO_PARAMS })).rejects.toThrow(
      'The server cannot read the types to merge: database-not-configured.',
    );
  });
});
