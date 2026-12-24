import { render, screen, within } from '@testing-library/react';
import { redirect } from 'next/navigation';
import { beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase } from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertDetectedTrackedCase,
  insertEventType,
  insertPlayer,
  insertWithdrawnEventCount,
  leaguePlayerId,
  MEDIA_STORM,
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

/** The validation page of a build that serves `lot`, for a signed-in owner, on `db` when given. */
async function pageOfLot(lot: '1' | '2', db?: Database) {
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
  const { default: ValidationTablePage } = await import('./page');
  return ValidationTablePage;
}

/** The page's answer to the address `params`. */
async function openedWith(
  page: Awaited<ReturnType<typeof pageOfLot>>,
  params: Record<string, string> = {},
) {
  return page({ params: Promise.resolve({}), searchParams: Promise.resolve(params) });
}

/** A database whose second player has a tracked case, with three events withdrawn. */
async function trackedDatabase(): Promise<Database> {
  onTestFinished(installFakeClock(fixedClock(NOW)));
  const database = await createTestDatabase();
  onTestFinished(database.close);
  const { db } = database;
  await insertEventType(db);
  await insertPlayer(db, { source: 'p01' });
  await insertPlayer(db, { source: 'p02' });
  await insertDetectedTrackedCase(db, { playerId: leaguePlayerId('p02') });
  await insertWithdrawnEventCount(db, 3);
  return db;
}

describe('ValidationTablePage', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  // Loads the page's modules once, outside the tests, as a static import does: each test
  // then imports them afresh for its lot, which takes milliseconds once they are loaded.
  beforeAll(async () => {
    await import('./page');
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[IHM-16] answers not found while the lot is 1, before any session check', async () => {
    const page = await pageOfLot('1');

    await expect(openedWith(page)).rejects.toMatchObject(NOT_FOUND);
    expect(guardScreen).not.toHaveBeenCalled();
    expect(getDb).not.toHaveBeenCalled();
  });

  it('stops at the redirect of the guard, before it reads anything', async () => {
    const page = await pageOfLot('2');
    // The real guard is async: its redirect rejects the promise it returns.
    guardScreen.mockImplementation(async () => {
      await Promise.resolve();
      redirect('/log-in?next=%2Fvalidation');
    });

    await expect(openedWith(page)).rejects.toMatchObject({
      digest: 'NEXT_REDIRECT;replace;/log-in?next=%2Fvalidation;307;',
    });
    expect(getDb).not.toHaveBeenCalled();
  });

  it('fails the screen, for the error screen to show, on a server without a database', async () => {
    const page = await pageOfLot('2');

    await expect(openedWith(page)).rejects.toThrow(
      'The server cannot read the validation table: database-not-configured.',
    );
  });

  it('[IHM-35] checks the session, then shows the rows that the address filters', async () => {
    const page = await pageOfLot('2', await trackedDatabase());

    render(await openedWith(page, { player: leaguePlayerId('p02') }));

    expect(guardScreen).toHaveBeenCalledExactlyOnceWith('/validation');
    expect(guardScreen.mock.invocationCallOrder[0]).toBeLessThan(
      getDb.mock.invocationCallOrder[0] ?? 0,
    );
    expect(
      screen.getByText('Filtered by Dario Castell: 6 of 8 rows, the overall rows included'),
    ).toBeVisible();
    // His only case awaits its game: the filter leaves the empty state in place (IHM-56).
    expect(screen.getByRole('heading', { name: 'No measured tracked case yet' })).toBeVisible();
    expect(
      within(screen.getByRole('region', { name: 'Current rows' }))
        .getAllByText(/, assessment: /u)
        .slice(4)
        .map((summary) => summary.textContent),
    ).toStrictEqual([
      'Dario Castell, assessment: too few tracked cases to conclude (0 of 10)',
      'Dario Castell, Media storm, assessment: too few tracked cases to conclude (0 of 10)',
    ]);
  });

  it.each([
    { address: 'without a filter', params: {}, filters: 0 },
    { address: 'filtered by a player', params: { player: leaguePlayerId('p02') }, filters: 1 },
    { address: 'filtered by a type', params: { type: MEDIA_STORM }, filters: 1 },
    {
      address: 'filtered by a player and a type without a row together',
      params: { player: leaguePlayerId('p01'), type: MEDIA_STORM },
      filters: 1,
    },
  ])(
    '[DSN-29] [IHM-51] [SUI-28] heads the table with the withdrawn-events counter, the last parameter change and the three reading rules, $address',
    async ({ params, filters }) => {
      const page = await pageOfLot('2', await trackedDatabase());

      render(await openedWith(page, params));

      expect(screen.getByRole('heading', { level: 1, name: 'Validation table' })).toBeVisible();
      expect(screen.getAllByRole('definition')[0]).toHaveTextContent(/^3Events withdrawn/u);
      expect(screen.getAllByRole('definition')[1]).toHaveTextContent(/^No change yet$/u);
      expect(
        within(screen.getByRole('region', { name: 'How to read this table' }))
          .getAllByRole('listitem')
          .map((rule) => rule.textContent),
      ).toStrictEqual([
        'Even if the effect is real, the gap of tracked cases will usually be smaller than the announced gap, because the profiles kept are partly those chance favored.',
        'With many rows, some will look confirmed by chance.',
        'The overall row is the first to gather enough cases to say anything.',
      ]);
      expect(screen.queryAllByText(/^Filtered by /u)).toHaveLength(filters);
    },
  );
});
