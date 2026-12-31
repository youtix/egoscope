import { render, screen, within } from '@testing-library/react';
import { redirect } from 'next/navigation';
import { beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase } from '@/lib/db';
import { DATABASE_TEST_TIMEOUT_MS, insertCollectionRun, insertDetectionRun } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

// The guard proves itself on a database of its own (screen-guard.test.ts): the page owns
// the path it passes, that it calls the guard first, and that a redirect of the guard stops
// it. One mock of each for every fresh import of the page, since the file resets the modules
// for each lot.
const guardScreen = vi.fn();
const getDb = vi.fn();

// What `notFound()` throws, which Next.js answers with the not-found screen.
const NOT_FOUND = { digest: 'NEXT_HTTP_ERROR_FALLBACK;404' };
// 18 November 2026 at 00:30 UTC, 01:30 on the 18th in Paris.
const AT = toEpochMs(Date.UTC(2026, 10, 18, 0, 30));
const DAY = '2026-11-18';
const NO_PARAMS = Promise.resolve({});
const MINUTE_MS = 60_000;

/** The detection journal of a build that serves `lot`, for a signed-in owner. */
async function pageOfLot(lot: '1' | '2') {
  vi.stubEnv('EGOSCOPE_LOT', lot);
  vi.resetModules();
  // Mocked afresh after the reset, so that the rest of each module, `isLotActive` among it,
  // reads the lot of this test.
  vi.doMock(import('@/lib/navigation'), async (importOriginal) => ({
    ...(await importOriginal()),
    guardScreen,
  }));
  vi.doMock(import('@/lib/db'), async (importOriginal) => ({ ...(await importOriginal()), getDb }));
  guardScreen.mockReset();
  getDb.mockReset();
  guardScreen.mockResolvedValue({ id: 4, device: 'Phone', openedAt: AT, passwordStatus: 'chosen' });
  const { default: DetectionJournalPage } = await import('./page');
  return DetectionJournalPage;
}

describe('DetectionJournalPage', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  // Loads the page's modules once, outside the tests, as a static import does: each test
  // then imports them afresh for its lot, which takes milliseconds once they are loaded.
  beforeAll(async () => {
    await import('./page');
  });

  it('[IHM-16] answers not found while the lot is 1, before any session check', async () => {
    const DetectionJournalPage = await pageOfLot('1');

    await expect(
      DetectionJournalPage({ params: NO_PARAMS, searchParams: NO_PARAMS }),
    ).rejects.toMatchObject(NOT_FOUND);
    expect(guardScreen).not.toHaveBeenCalled();
  });

  it('[CA-DET-33] [DET-56] checks the session, then shows the runs of the period and its indicators', async () => {
    onTestFinished(installFakeClock(fixedClock(AT)));
    const database = await createTestDatabase();
    onTestFinished(database.close);
    const run = await insertCollectionRun(database.db, { overrides: { taskKey: 'detection' } });
    await insertDetectionRun(database.db, {
      taskRunId: run.id,
      overrides: { articlesReceived: 1250 },
    });
    const DetectionJournalPage = await pageOfLot('2');
    getDb.mockResolvedValue({ ok: true, db: database.db });

    render(
      await DetectionJournalPage({
        params: NO_PARAMS,
        searchParams: Promise.resolve({ from: DAY, to: DAY }),
      }),
    );

    expect(guardScreen).toHaveBeenCalledExactlyOnceWith('/collection/detection-journal');
    expect(screen.getByRole('heading', { level: 1, name: 'Detection journal' })).toBeVisible();
    const runs = screen.getByRole('list', { name: 'Detection runs' });
    expect(within(runs).getByText('Event detection, started Wed 18 Nov 2026, 01:30')).toBeVisible();
    expect(within(runs).getByText('1,250')).toBeVisible();
    expect(screen.getByRole('heading', { level: 3, name: 'No indicator to show' })).toBeVisible();
  });

  it('[IHM-18] [IHM-56] says that a page past the last one has no run, with and without a period that holds runs', async () => {
    onTestFinished(installFakeClock(fixedClock(AT)));
    const database = await createTestDatabase();
    onTestFinished(database.close);
    for (const minutesBefore of [2, 1, 0]) {
      const startedAt = new Date(AT - minutesBefore * MINUTE_MS);
      const run = await insertCollectionRun(database.db, {
        overrides: { taskKey: 'detection', dueAt: startedAt, startedAt },
      });
      await insertDetectionRun(database.db, { taskRunId: run.id });
    }
    const DetectionJournalPage = await pageOfLot('2');
    getDb.mockResolvedValue({ ok: true, db: database.db });
    const cases = [
      [{}, '/collection/detection-journal?from=&to=&page=1'],
      [{ from: DAY, to: DAY }, `/collection/detection-journal?from=${DAY}&to=${DAY}&page=1`],
    ] as const;

    for (const [period, href] of cases) {
      // The premise: the same read lists the three runs on its first page.
      const { unmount: leaveFirstPage } = render(
        await DetectionJournalPage({ params: NO_PARAMS, searchParams: Promise.resolve(period) }),
      );
      const runs = screen.getByRole('list', { name: 'Detection runs' });
      expect(
        within(runs)
          .getAllByText(/^Event detection, started /u)
          .map((title) => title.textContent),
      ).toStrictEqual([
        'Event detection, started Wed 18 Nov 2026, 01:30',
        'Event detection, started Wed 18 Nov 2026, 01:29',
        'Event detection, started Wed 18 Nov 2026, 01:28',
      ]);
      leaveFirstPage();

      const { unmount } = render(
        await DetectionJournalPage({
          params: NO_PARAMS,
          searchParams: Promise.resolve({ ...period, page: '9' }),
        }),
      );

      expect(screen.getByRole('heading', { level: 2, name: 'This page has no run' })).toBeVisible();
      expect(screen.getByRole('link', { name: 'Go to the first page' })).toHaveAttribute(
        'href',
        href,
      );
      expect(screen.queryByText(/Detection has not run yet/u)).not.toBeInTheDocument();
      unmount();
    }
  });

  it('stops at the redirect of the guard, before it reads anything', async () => {
    const DetectionJournalPage = await pageOfLot('2');
    // The real guard is async: its redirect rejects the promise it returns.
    guardScreen.mockImplementation(async () => {
      await Promise.resolve();
      redirect('/log-in?next=%2Fcollection%2Fdetection-journal');
    });

    await expect(
      DetectionJournalPage({ params: NO_PARAMS, searchParams: NO_PARAMS }),
    ).rejects.toMatchObject({
      digest: 'NEXT_REDIRECT;replace;/log-in?next=%2Fcollection%2Fdetection-journal;307;',
    });
    expect(getDb).not.toHaveBeenCalled();
  });

  it('fails the screen, for the error screen to show, on a server without a database', async () => {
    const DetectionJournalPage = await pageOfLot('2');
    getDb.mockResolvedValue({ ok: false, error: { kind: 'database-not-configured' } });

    await expect(
      DetectionJournalPage({ params: NO_PARAMS, searchParams: NO_PARAMS }),
    ).rejects.toThrow('The server cannot read the detection journal: database-not-configured.');
  });
});
