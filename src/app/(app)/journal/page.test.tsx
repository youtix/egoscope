import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase } from '@/lib/db';
import { record } from '@/lib/journal';
import { guardScreen } from '@/lib/navigation';
import { DATABASE_TEST_TIMEOUT_MS } from '@/lib/testing';
import { toEpochMs } from '@/lib/time';

import ActivityJournalPage from './page';

import type { Database } from '@/lib/db';

const { getDb } = vi.hoisted(() => ({ getDb: vi.fn() }));
vi.mock(import('@/lib/db'), async (importOriginal) => ({ ...(await importOriginal()), getDb }));
vi.mock(import('@/lib/navigation'), async (importOriginal) => ({
  ...(await importOriginal()),
  guardScreen: vi.fn(),
}));

// 18 November 2026 at 00:30 UTC, 01:30 on the 18th in Paris.
const AT = toEpochMs(Date.UTC(2026, 10, 18, 0, 30));
const NO_PARAMS = Promise.resolve({});

/** A device with an open session, on a database holding one refused login, which getDb gives. */
async function signedInWithJournal(): Promise<Database> {
  vi.mocked(guardScreen).mockResolvedValue({
    id: 4,
    device: 'Phone',
    openedAt: AT,
    passwordStatus: 'chosen',
  });
  const database = await createTestDatabase();
  onTestFinished(database.close);
  await database.db.transaction(async (tx) => {
    await record(tx, { messageKey: 'login_refused', occurredAt: AT });
  });
  getDb.mockResolvedValue({ ok: true, db: database.db });
  return database.db;
}

describe('ActivityJournalPage', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[IHM-38] checks the session, then lists the entries in the zone it names', async () => {
    await signedInWithJournal();

    render(await ActivityJournalPage({ params: NO_PARAMS, searchParams: NO_PARAMS }));

    expect(guardScreen).toHaveBeenCalledExactlyOnceWith('/journal');
    expect(screen.getByRole('heading', { level: 1, name: 'Activity journal' })).toBeVisible();
    expect(screen.getByText('Times in Paris time')).toBeVisible();
    expect(screen.getByText('Wed 18 Nov 2026, 01:30')).toBeVisible();
    expect(
      within(screen.getByRole('list', { name: 'Journal entries' })).getByText('Login refused'),
    ).toBeVisible();
  });

  it('[IHM-51] [IHM-10] guards the address of one entry, which a login returns to, and shows that entry', async () => {
    await signedInWithJournal();

    render(
      await ActivityJournalPage({
        params: NO_PARAMS,
        searchParams: Promise.resolve({ entry: '1' }),
      }),
    );

    expect(guardScreen).toHaveBeenCalledExactlyOnceWith('/journal?entry=1');
    expect(screen.getByRole('link', { name: 'See every entry' })).toHaveAttribute(
      'href',
      '/journal',
    );
  });

  it('[CL-IHM-19] answers not found for an entry that does not exist', async () => {
    await signedInWithJournal();

    await expect(
      ActivityJournalPage({ params: NO_PARAMS, searchParams: Promise.resolve({ entry: '99' }) }),
    ).rejects.toMatchObject({ digest: 'NEXT_HTTP_ERROR_FALLBACK;404' });
  });

  it('[IHM-38] fails the screen, for the error screen to show, on a server without a database', async () => {
    getDb.mockResolvedValue({ ok: false, error: { kind: 'database-not-configured' } });

    await expect(
      ActivityJournalPage({ params: NO_PARAMS, searchParams: NO_PARAMS }),
    ).rejects.toThrow('The server cannot read the journal: database-not-configured.');
  });
});
