import { render, screen, within } from '@testing-library/react';
import { redirect } from 'next/navigation';
import { beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase, games } from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertAlertSheet,
  insertAwaitingCase,
  insertDetectedEvent,
  insertEventType,
  insertLeagueSeason,
  insertPlayer,
  insertSheetEvent,
  insertSheetOutcome,
  insertSheetSection,
  insertSheetSnapshot,
  insertTrackedCase,
  leaguePlayerId,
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
const NOW = toEpochMs(Date.UTC(2026, 10, 23, 9));
const SEASON = '2024-25';
// A case measured 0.8 standard deviations below its season mean, final.
const REFUTED_GAP = -0.8;
const MEASURED = {
  status: 'measured',
  statusReason: null,
  performanceIndex: 9.1,
  baselineSeason: SEASON,
  baselinePhase: 'regular_season',
  baselineGameCount: 9,
  baselineMean: 12.4,
  baselineStandardDeviation: 4.125,
  baselineStatus: 'final',
  baselineIsPartial: false,
  normalizedGap: REFUTED_GAP,
  gapStatus: 'final',
} as const;

/** The Alerts screen of a build that serves `lot`, for a signed-in owner, on `db` when given. */
async function alertsOfLot(lot: '1' | '2', db?: Database) {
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
  const { default: AlertsPage } = await import('./page');
  return AlertsPage;
}

/** A database of its own, on a clock fixed at NOW. */
async function alertsDatabase(): Promise<Database> {
  onTestFinished(installFakeClock(fixedClock(NOW)));
  const database = await createTestDatabase();
  onTestFinished(database.close);
  return database.db;
}

/** A closed sheet of a probable increase whose tracked case, below the season mean, refuted it (SUI-22). */
async function refutedSheet(db: Database): Promise<number> {
  await insertEventType(db);
  await insertLeagueSeason(db, SEASON);
  const [measuredGame] = await db.select({ id: games.id }).from(games).limit(1);
  const { id: playerId } = await insertPlayer(db);
  const { id: caseId } = await insertAwaitingCase(db, {
    playerId,
    overrides: { ...MEASURED, measuredGameId: measuredGame?.id },
  });
  await insertTrackedCase(db, { caseId, overrides: { category: 'refuted' } });
  const event = await insertDetectedEvent(db, { playerId, overrides: { caseId } });
  const sheet = await insertAlertSheet(db, { playerId, overrides: { status: 'closed' } });
  const section = await insertSheetSection(db, { alertSheetId: sheet.id });
  await insertSheetSnapshot(db, {
    owner: { sectionId: section.id },
    overrides: { verdictLevel: 'probable' },
  });
  const placed = await insertSheetEvent(db, { sectionId: section.id, playerEventId: event.id });
  await insertSheetOutcome(db, { sheetEventId: placed.id });
  return sheet.id;
}

/** The page's answer to the address `params`. */
async function openedWith(
  page: Awaited<ReturnType<typeof alertsOfLot>>,
  params: Record<string, string> = {},
) {
  return page({ params: Promise.resolve({}), searchParams: Promise.resolve(params) });
}

describe('AlertsPage', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  // Loads the page's modules once, outside the tests, as a static import does: each test
  // then imports them afresh for its lot, which takes milliseconds once they are loaded.
  beforeAll(async () => {
    await import('./page');
  });

  it('[IHM-16] answers not found while the lot is 1, before any session check', async () => {
    const page = await alertsOfLot('1');

    await expect(openedWith(page)).rejects.toMatchObject(NOT_FOUND);
    expect(guardScreen).not.toHaveBeenCalled();
  });

  it('[IHM-16] [IHM-56] shows Alerts, with its title, to a signed-in owner in Lot 2, and says why it is empty before any sheet', async () => {
    const page = await alertsOfLot('2', await alertsDatabase());

    render(await openedWith(page));

    expect(screen.getByRole('heading', { level: 1, name: 'Alerts' })).toBeVisible();
    expect(guardScreen).toHaveBeenCalledExactlyOnceWith('/alerts');
    expect(screen.getByRole('heading', { level: 2, name: 'No alert sheet yet' })).toBeVisible();
  });

  it('[IHM-33] [IHM-49] shows the sheets that the address filters, with the total', async () => {
    const db = await alertsDatabase();
    await insertEventType(db);
    for (const source of ['p01', 'p04'] as const) {
      const { id: playerId } = await insertPlayer(db, { source });
      const { id: alertSheetId } = await insertAlertSheet(db, { playerId });
      await insertSheetSection(db, { alertSheetId });
    }
    const page = await alertsOfLot('2', db);

    render(await openedWith(page, { player: leaguePlayerId('p04') }));

    const open = within(screen.getByRole('list', { name: 'Open' }));
    expect(open.getAllByRole('listitem')).toHaveLength(1);
    expect(open.getByText('Corwin Ashgrove')).toBeVisible();
    expect(screen.getByText('1 alert sheet of 2')).toBeVisible();
  });

  it('[CA-ALE-16] [ALE-28] [IHM-33] keeps in the closed section a sheet whose outcome contradicts its probable increase, with its gap and its category', async () => {
    const db = await alertsDatabase();
    const number = await refutedSheet(db);
    const page = await alertsOfLot('2', db);

    render(await openedWith(page));

    const closed = within(screen.getByRole('list', { name: 'Closed' }));
    expect(closed.getByRole('link', { name: `Sheet no. ${String(number)}` })).toHaveAttribute(
      'href',
      `/alerts/${String(number)}`,
    );
    expect(closed.getByText('probable, increase')).toBeVisible();
    expect(closed.getByText('−0.80')).toBeVisible();
    expect(closed.getByText('Refuted')).toBeVisible();
  });

  it('stops at the redirect of the guard, before it reads anything', async () => {
    const page = await alertsOfLot('2');
    // The real guard is async: its redirect rejects the promise it returns.
    guardScreen.mockImplementation(async () => {
      await Promise.resolve();
      redirect('/log-in?next=%2Falerts');
    });

    await expect(openedWith(page)).rejects.toMatchObject({
      digest: 'NEXT_REDIRECT;replace;/log-in?next=%2Falerts;307;',
    });
    expect(getDb).not.toHaveBeenCalled();
  });

  it('fails the screen, for the error screen to show, on a server without a database', async () => {
    const page = await alertsOfLot('2');

    await expect(openedWith(page)).rejects.toThrow(
      'The server cannot read the alert history: database-not-configured.',
    );
  });
});
