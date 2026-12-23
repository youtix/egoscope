import { render, screen, within } from '@testing-library/react';
import { redirect } from 'next/navigation';
import { beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase } from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertCollectionRun,
  insertPressSource,
  insertSourceRead,
  setOwnerParam,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import type { Database } from '@/lib/db';

// The guard proves itself on a database of its own (screen-guard.test.ts): the page owns
// the path it passes. One mock of each for every fresh import of the page, since the file
// resets the modules for each lot.
const guardScreen = vi.fn();
const getDb = vi.fn();

// What `notFound()` throws, which Next.js answers with the not-found screen.
const NOT_FOUND = { digest: 'NEXT_HTTP_ERROR_FALLBACK;404' };
// Monday 9 November 2026, 09:00 in Paris.
const NOW = toEpochMs(Date.UTC(2026, 10, 9, 8));
const HOUR_MS = 3_600_000;

/** The journal of a build that serves `lot`, for a signed-in owner, on `db` when given. */
async function journalOfLot(lot: '1' | '2', db?: Database) {
  vi.stubEnv('EGOSCOPE_LOT', lot);
  vi.resetModules();
  // Mocked afresh after the reset, so that the rest of each module, `isLotActive` among it,
  // reads the lot of this test.
  vi.doMock(import('@/lib/navigation'), async (importOriginal) => ({
    ...(await importOriginal()),
    guardScreen,
  }));
  vi.doMock(import('@/lib/db'), async (importOriginal) => ({ ...(await importOriginal()), getDb }));
  guardScreen.mockResolvedValue({
    id: 4,
    device: 'Phone',
    openedAt: NOW,
    passwordStatus: 'chosen',
  });
  getDb.mockResolvedValue(
    db === undefined ? { ok: false, error: { kind: 'database-not-configured' } } : { ok: true, db },
  );
  const { default: CollectionJournalPage } = await import('./page');
  return CollectionJournalPage;
}

/** A database of its own, on a clock fixed at NOW. */
async function journalDatabase(): Promise<Database> {
  onTestFinished(installFakeClock(fixedClock(NOW)));
  const database = await createTestDatabase();
  onTestFinished(database.close);
  return database.db;
}

/** The page's answer to the address `params`. */
async function openedWith(
  page: Awaited<ReturnType<typeof journalOfLot>>,
  params: Record<string, string> = {},
) {
  return page({ params: Promise.resolve({}), searchParams: Promise.resolve(params) });
}

describe('CollectionJournalPage', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  // Loads the page's modules once, outside the tests, as a static import does: each test
  // then imports them afresh for its lot, which takes milliseconds once they are loaded.
  beforeAll(async () => {
    await import('./page');
  });

  it('[IHM-16] answers not found while the lot is 1, before any session check', async () => {
    const page = await journalOfLot('1');

    await expect(openedWith(page)).rejects.toMatchObject(NOT_FOUND);
    expect(guardScreen).not.toHaveBeenCalled();
  });

  it('stops at the redirect of the guard, before it reads anything', async () => {
    const page = await journalOfLot('2');
    // The real guard is async: its redirect rejects the promise it returns.
    guardScreen.mockImplementation(async () => {
      await Promise.resolve();
      redirect('/log-in?next=%2Fcollection%2Fruns');
    });

    await expect(openedWith(page)).rejects.toMatchObject({
      digest: 'NEXT_REDIRECT;replace;/log-in?next=%2Fcollection%2Fruns;307;',
    });
    expect(getDb).not.toHaveBeenCalled();
  });

  it('fails the screen, for the error screen to show, on a server without a database', async () => {
    const page = await journalOfLot('2');

    await expect(openedWith(page)).rejects.toThrow(
      'The server cannot read the collection journal: database-not-configured.',
    );
  });

  it('[COL-49] [IHM-56] checks the session, then says why the journal is empty before any run', async () => {
    const page = await journalOfLot('2', await journalDatabase());

    render(await openedWith(page));

    expect(guardScreen).toHaveBeenCalledExactlyOnceWith('/collection/runs');
    expect(screen.getByRole('heading', { level: 1, name: 'Collection journal' })).toBeVisible();
    expect(screen.getByText('Times in Paris time')).toBeVisible();
    expect(
      screen.getByText(
        'No collection has run yet. The journal fills at the next scheduled collection, or when you collect now.',
      ),
    ).toBeVisible();
    // Nothing filters the journal, so there is no filter to clear and no other slice.
    expect(screen.queryAllByRole('link').map((link) => link.textContent)).toStrictEqual([]);
  });

  it('[CA-COL-25] [COL-49] shows, filtered on a source that failed, the entry of the run with its reason in plain words and the way to its articles', async () => {
    const db = await journalDatabase();
    const granite = await insertPressSource(db, {
      overrides: { outletName: 'Granite Ridge Gazette' },
    });
    const tidewater = await insertPressSource(db, {
      overrides: { outletName: 'Tidewater Tribune Sports' },
    });
    const failedRun = await insertCollectionRun(db, {
      overrides: {
        startedAt: new Date(NOW - 2 * HOUR_MS),
        finishedAt: new Date(NOW - 2 * HOUR_MS),
      },
    });
    const otherRun = await insertCollectionRun(db);
    await insertSourceRead(db, {
      taskRunId: failedRun.id,
      pressSourceId: granite.id,
      overrides: { outcome: 'failure', failureReason: 'unreachable', readAttempts: 3 },
    });
    await insertSourceRead(db, { taskRunId: otherRun.id, pressSourceId: tidewater.id });
    const page = await journalOfLot('2', db);

    render(await openedWith(page, { source: String(granite.id) }));

    const entries = within(screen.getByRole('list', { name: 'Collection runs' })).getAllByRole(
      'link',
      {
        name: /^Run of /u,
      },
    );
    expect(entries.map((link) => link.getAttribute('href'))).toStrictEqual([
      `/collection/runs/${String(failedRun.id)}`,
    ]);
    expect(screen.getByText('The feed could not be reached')).toBeVisible();
    expect(screen.getByRole('combobox', { name: 'Source' })).toHaveValue(String(granite.id));
    expect(screen.getByRole('link', { name: 'Clear the filters' })).toBeVisible();
  });

  it("[COL-48] [IHM-14] writes the instants of each entry in the owner's zone, which it states once", async () => {
    const db = await journalDatabase();
    await setOwnerParam(db, 'display.timeZone', 'America/New_York');
    // Started and finished at NOW, 03:00 in New York, and four minutes later.
    await insertCollectionRun(db, {
      overrides: { startedAt: new Date(NOW), finishedAt: new Date(NOW + 4 * 60_000) },
    });
    const page = await journalOfLot('2', db);

    render(await openedWith(page));

    expect(screen.getByText('Times in New York time')).toBeVisible();
    expect(screen.getByRole('link', { name: 'Run of Mon 9 Nov 2026, 03:00' })).toBeVisible();
    expect(screen.getByText('Mon 9 Nov 2026, 03:04')).toBeVisible();
    expect(screen.getByText('Days in New York time')).toBeVisible();
  });

  it('[IHM-49] [IHM-56] says which filter it refused, and that no run matches the filters it applied', async () => {
    const db = await journalDatabase();
    await insertCollectionRun(db, { overrides: { trigger: 'scheduled' } });
    const page = await journalOfLot('2', db);

    render(await openedWith(page, { source: '12', origin: 'on_demand' }));

    expect(screen.getByRole('heading', { name: 'These filters were not applied' })).toBeVisible();
    expect(
      screen.getAllByText('This source is not in the list: choose one of the sources offered.')[0],
    ).toBeVisible();
    expect(
      screen.getByText(
        'No run matches these filters. Choose another source, origin or period, or clear the filters.',
      ),
    ).toBeVisible();
  });

  it('[IHM-18] moves between the slices of the journal, keeping its filter', async () => {
    const db = await journalDatabase();
    await insertCollectionRun(db);
    const page = await journalOfLot('2', db);

    render(await openedWith(page, { origin: 'scheduled', page: '2' }));

    const pages = screen.getByRole('navigation', { name: 'Pages of the runs' });
    expect(within(pages).getByText('Page 2')).toBeVisible();
    expect(within(pages).getByRole('link', { name: 'Previous page' })).toHaveAttribute(
      'href',
      '/collection/runs?source=&origin=scheduled&from=&to=&page=1',
    );
    expect(within(pages).queryByRole('link', { name: 'Next page' })).not.toBeInTheDocument();
  });
});
