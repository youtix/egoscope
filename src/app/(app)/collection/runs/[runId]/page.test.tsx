import { render, screen } from '@testing-library/react';
import { redirect } from 'next/navigation';
import { beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase } from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertArticle,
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
const MINUTE_MS = 60_000;

/** The detail of a build that serves `lot`, for a signed-in owner, on `db` when given. */
async function detailOfLot(lot: '1' | '2', db?: Database) {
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
  const { default: RunDetailPage } = await import('./page');
  return async (address: string | Promise<{ runId: string }>) =>
    RunDetailPage({
      params: typeof address === 'string' ? Promise.resolve({ runId: address }) : address,
      searchParams: Promise.resolve({}),
    });
}

/** A database of its own, on a clock fixed at NOW. */
async function runDatabase(): Promise<Database> {
  onTestFinished(installFakeClock(fixedClock(NOW)));
  const database = await createTestDatabase();
  onTestFinished(database.close);
  return database.db;
}

describe('RunDetailPage', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  // Loads the page's modules once, outside the tests, as a static import does: each test
  // then imports them afresh for its lot, which takes milliseconds once they are loaded.
  beforeAll(async () => {
    await import('./page');
  });

  it('[IHM-16] answers not found while the lot is 1, before any session check', async () => {
    const open = await detailOfLot('1');

    await expect(open('41')).rejects.toMatchObject(NOT_FOUND);
    expect(guardScreen).not.toHaveBeenCalled();
  });

  it('[IHM-16] [IHM-64] answers not found while the lot is 1 without waiting for its address', async () => {
    const open = await detailOfLot('1');
    // An address that never comes, as at the prerender of the page, and a later turn of the
    // event loop, so that a page that waits for it fails the test instead of hanging it.
    const address = new Promise<never>(() => undefined);
    const later = new Promise((resolve) => setTimeout(resolve, 0, 'waiting for the address'));

    await expect(Promise.race([open(address), later])).rejects.toMatchObject(NOT_FOUND);
  });

  it('[CL-IHM-19] answers not found for a segment that names no run, before any session check', async () => {
    const open = await detailOfLot('2');

    await expect(open('abc')).rejects.toMatchObject(NOT_FOUND);
    await expect(open('2147483648')).rejects.toMatchObject(NOT_FOUND);
    expect(guardScreen).not.toHaveBeenCalled();
  });

  it('[CL-IHM-19] stops at the redirect of the guard, before it reads anything', async () => {
    const open = await detailOfLot('2');
    // The real guard is async: its redirect rejects the promise it returns.
    guardScreen.mockImplementation(async () => {
      await Promise.resolve();
      redirect('/log-in?next=%2Fcollection%2Fruns%2F41');
    });

    await expect(open('41')).rejects.toMatchObject({
      digest: 'NEXT_REDIRECT;replace;/log-in?next=%2Fcollection%2Fruns%2F41;307;',
    });
    expect(guardScreen).toHaveBeenCalledExactlyOnceWith('/collection/runs/41');
    expect(getDb).not.toHaveBeenCalled();
  });

  it('fails the screen, for the error screen to show, on a server without a database', async () => {
    const open = await detailOfLot('2');

    await expect(open('41')).rejects.toThrow(
      'The server cannot read the collection journal: database-not-configured.',
    );
    expect(guardScreen).toHaveBeenCalledExactlyOnceWith('/collection/runs/41');
  });

  it('[CL-IHM-19] guards the path of the run, then answers not found for a run that the journal does not hold', async () => {
    const db = await runDatabase();
    const other = await insertCollectionRun(db, { overrides: { taskKey: 'purge' } });
    const open = await detailOfLot('2', db);

    await expect(open(String(other.id))).rejects.toMatchObject(NOT_FOUND);
    expect(guardScreen).toHaveBeenCalledExactlyOnceWith(`/collection/runs/${String(other.id)}`);
  });

  it("[COL-48] [IHM-14] writes the instants of the run and of its articles in the owner's zone, which it states once", async () => {
    const db = await runDatabase();
    await setOwnerParam(db, 'display.timeZone', 'America/New_York');
    const source = await insertPressSource(db, {
      overrides: { outletName: 'Tidewater Tribune Sports' },
    });
    // Started at NOW, 03:00 in New York; its article first collected a minute earlier.
    const collected = await insertCollectionRun(db);
    await insertArticle(db, {
      pressSourceId: source.id,
      overrides: {
        title: 'Harbor City edges the Lakeshore team in overtime',
        outletName: 'Tidewater Tribune Sports',
        retainedPublishedAt: new Date(NOW - 2 * MINUTE_MS),
        firstCollectedAt: new Date(NOW - MINUTE_MS),
        firstTaskRunId: collected.id,
      },
    });
    const open = await detailOfLot('2', db);

    render(await open(String(collected.id)));

    expect(screen.getByText('Times in New York time')).toBeVisible();
    expect(
      screen.getByRole('heading', { level: 2, name: 'Run of Mon 9 Nov 2026, 03:00' }),
    ).toBeVisible();
    expect(
      screen.getByText('Tidewater Tribune Sports, first collected Mon 9 Nov 2026, 02:59'),
    ).toBeVisible();
  });

  it('[COL-49] [CA-COL-25] lists the articles that the run recorded and that are kept, each opening its screen, and counts the others', async () => {
    const db = await runDatabase();
    const source = await insertPressSource(db, {
      overrides: { outletName: 'Tidewater Tribune Sports' },
    });
    const collected = await insertCollectionRun(db);
    const later = await insertCollectionRun(db);
    await insertSourceRead(db, {
      taskRunId: collected.id,
      pressSourceId: source.id,
      overrides: { itemsRead: 9, newArticles: 3 },
    });
    // Recorded in this order at two instants, and listed first collected first.
    const second = await insertArticle(db, {
      pressSourceId: source.id,
      overrides: {
        title: 'Coach praises the bench of Harbor City',
        outletName: 'Tidewater Tribune Sports',
        firstTaskRunId: collected.id,
      },
    });
    const first = await insertArticle(db, {
      pressSourceId: source.id,
      overrides: {
        title: 'Harbor City edges the Lakeshore team in overtime',
        outletName: 'Tidewater Tribune Sports',
        retainedPublishedAt: new Date(NOW - 2 * MINUTE_MS),
        firstCollectedAt: new Date(NOW - MINUTE_MS),
        firstTaskRunId: collected.id,
      },
    });
    await insertArticle(db, {
      pressSourceId: source.id,
      overrides: { title: 'A story of the next run', firstTaskRunId: later.id },
    });
    const open = await detailOfLot('2', db);

    render(await open(String(collected.id)));

    const articles = screen
      .getAllByRole('link')
      .filter((link) => link.getAttribute('href')?.startsWith('/collection/articles/') === true);
    expect(articles.map((link) => [link.textContent, link.getAttribute('href')])).toStrictEqual([
      [
        'Harbor City edges the Lakeshore team in overtime',
        `/collection/articles/${String(first.id)}`,
      ],
      ['Coach praises the bench of Harbor City', `/collection/articles/${String(second.id)}`],
    ]);
    expect(
      screen.getByText('Tidewater Tribune Sports, first collected Mon 9 Nov 2026, 08:59'),
    ).toBeVisible();
    expect(screen.getByText('1 article no longer kept, purged or erased')).toBeVisible();
    expect(
      screen.getByRole('heading', { level: 3, name: 'Tidewater Tribune Sports' }),
    ).toBeVisible();
  });
});
