import { render, screen, within } from '@testing-library/react';
import axe from 'axe-core';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase } from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertAlertSheet,
  insertEventType,
  insertExpectedGame,
  insertLeagueSeason,
  insertPlayer,
  insertSheetSection,
  insertSheetSnapshot,
  leaguePlayerId,
  teamOneGameOn,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import type { AlertSheetRow } from '@/lib/alerts';
import type { Database, getDb } from '@/lib/db';

// The database that `getDb()` gives the block: each test serves one of its own.
const harness = vi.hoisted(() => ({ getDb: vi.fn<typeof getDb>() }));

vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDb: harness.getDb,
}));

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
// Sunday 8 November 2026, noon in New York: team 1 of the league plays next on the 10th,
// then on the 13th (the league's README).
const NOW = toEpochMs(Date.UTC(2026, 10, 8, 17));
const HOUR_MS = 3_600_000;
const PLAYER = leaguePlayerId('p01');
const OTHER_PLAYER = leaguePlayerId('p02');
// Team 1's game of Tuesday 10 November 2026 in the US starts at 01:30 on the 11th in Paris.
const GAME_IN_FULL = 'Wednesday 11 November 2026, 01:30 Paris time — Tuesday evening in the US';

/** The block of a build that serves `lot`, which reads the lot when it loads. */
async function blockOfLot(lot: '1' | '2') {
  vi.stubEnv('EGOSCOPE_LOT', lot);
  vi.resetModules();
  const { AlertsBlock } = await import('./alerts-block');
  return AlertsBlock;
}

/** The block of the player of the Lot 2 build, rendered as the page renders it. */
async function openBlock(playerId: string = PLAYER): Promise<HTMLElement> {
  const AlertsBlock = await blockOfLot('2');
  return render(await AlertsBlock({ playerId })).container;
}

/** The sheet numbers that the lines link to, in their order. */
const linkedSheets = (view: HTMLElement) =>
  within(view)
    .queryAllByRole('link')
    .map((link) => link.getAttribute('href'));

describe('the alerts block', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  type SheetShape = Readonly<{
    hoursAgo: number;
    playerId?: string;
    status?: AlertSheetRow['status'];
    cancellationReason?: AlertSheetRow['cancellationReason'];
    isLate?: boolean;
    /** The US day of team 1's game that the sheet expects, none for an unknown game. */
    gameDay?: string;
    /** Whether its profile is still being computed. */
    isPending?: boolean;
  }>;

  /** A sheet of `shape`, produced `hoursAgo` before now, of the media storm, its expected game and its profile at issue; gives its path. */
  async function sheet(shape: SheetShape): Promise<string> {
    const { hoursAgo, playerId = PLAYER, gameDay, isPending = false, ...columns } = shape;
    const { id } = await insertAlertSheet(db, {
      playerId,
      overrides: { ...columns, producedAt: new Date(NOW - hoursAgo * HOUR_MS) },
    });
    const section = await insertSheetSection(db, {
      alertSheetId: id,
      overrides: isPending ? { profileState: 'pending', frozenAt: null } : {},
    });
    if (!isPending) {
      await insertSheetSnapshot(db, { owner: { sectionId: section.id } });
    }
    const game = gameDay === undefined ? null : await teamOneGameOn(db, gameDay);
    await insertExpectedGame(db, { alertSheetId: id, gameId: game?.gameId ?? null });
    return `/alerts/${String(id)}`;
  }

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(NOW)));
    const database = await createTestDatabase();
    onTestFinished(database.close);
    ({ db } = database);
    harness.getDb.mockResolvedValue({ ok: true, db });
    await insertEventType(db);
    await insertLeagueSeason(db, '2026-27');
    await insertPlayer(db);
    await insertPlayer(db, { source: 'p02' });
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[IHM-16] is absent while the build serves Lot 1, before any database read', async () => {
    await sheet({ hoursAgo: 1, gameDay: '2026-11-10' });
    const AlertsBlock = await blockOfLot('1');

    await expect(AlertsBlock({ playerId: PLAYER })).resolves.toBeNull();
    expect(harness.getDb).not.toHaveBeenCalled();
  });

  it('[CL-IHM-19] is absent for an address that holds no player identifier, and sends nothing to the database', async () => {
    const AlertsBlock = await blockOfLot('2');

    await expect(AlertsBlock({ playerId: 'p01' })).resolves.toBeNull();
    expect(harness.getDb).not.toHaveBeenCalled();
  });

  it('[IHM-22] [CL-IHM-22] [CL-IHM-27] lists his sheets, the open ones by tip-off then those with no known game, then the closed and the canceled ones newest first, each linking to its sheet', async () => {
    const laterGame = await sheet({ hoursAgo: 10, gameDay: '2026-11-13' });
    // Two sheets on one game: the lower number first, though it was produced earlier.
    const earlierGame = await sheet({ hoursAgo: 4, gameDay: '2026-11-10' });
    const sameGame = await sheet({ hoursAgo: 2, gameDay: '2026-11-10' });
    // Two with no known game: the most recently produced first, though its number is lower.
    const unknownGame = await sheet({ hoursAgo: 1 });
    const olderUnknownGame = await sheet({ hoursAgo: 6 });
    const olderClosed = await sheet({ hoursAgo: 30, status: 'closed', gameDay: '2026-11-10' });
    // Two closed and two canceled sheets produced at one instant: the higher number first (A-1).
    const newerClosed = await sheet({ hoursAgo: 20, status: 'closed', isLate: true });
    const tiedClosed = await sheet({ hoursAgo: 20, status: 'closed' });
    const dismissed = { status: 'canceled', cancellationReason: 'all_events_dismissed' } as const;
    const canceled = await sheet({ hoursAgo: 5, ...dismissed });
    const tiedCanceled = await sheet({ hoursAgo: 5, ...dismissed });
    await sheet({ hoursAgo: 3, playerId: OTHER_PLAYER, gameDay: '2026-11-10' });

    const view = await openBlock();

    expect(screen.getByRole('heading', { level: 2, name: 'Alerts' })).toBeVisible();
    expect(linkedSheets(view)).toStrictEqual([
      earlierGame,
      sameGame,
      laterGame,
      unknownGame,
      olderUnknownGame,
      tiedClosed,
      newerClosed,
      olderClosed,
      tiedCanceled,
      canceled,
    ]);
    const lines = within(view)
      .getAllByRole('listitem')
      .map((line) => line.textContent);
    expect(lines).toStrictEqual([
      expect.stringContaining(`Expected game${GAME_IN_FULL}`),
      expect.stringContaining(`Expected game${GAME_IN_FULL}`),
      expect.stringContaining('Verdictpossible, increaseProfile confidenceMedium7 valid cases'),
      expect.stringContaining('OpenTypeMedia stormExpected game unknownSchedule not published'),
      expect.stringContaining('OpenTypeMedia stormExpected game unknownSchedule not published'),
      expect.stringContaining('ClosedType'),
      expect.stringContaining('ClosedLate'),
      expect.stringContaining('ClosedType'),
      expect.stringContaining('CanceledType'),
      expect.stringContaining('CanceledType'),
    ]);
  });

  it('[IHM-56] says why it is empty while he has no sheet, whatever the sheets of other players', async () => {
    await sheet({ hoursAgo: 1, playerId: OTHER_PLAYER, gameDay: '2026-11-10' });

    const view = await openBlock();

    expect(screen.getByRole('heading', { level: 3, name: 'No alert sheet yet' })).toBeVisible();
    expect(
      screen.getByText('an alert is produced when a profiled player has a new event'),
    ).toBeVisible();
    expect(linkedSheets(view)).toStrictEqual([]);
  });

  it('[IHM-15] [CL-IHM-26] opens the definition of a term at its first label in the block only, the verdict on the first line that shows one', async () => {
    await sheet({ hoursAgo: 1, isPending: true });
    await sheet({ hoursAgo: 2 });
    await sheet({ hoursAgo: 3 });

    const view = await openBlock();

    const [pending, second] = within(view).getAllByRole('listitem');
    expect(pending?.textContent).toContain('Profile being computed');
    expect(screen.getAllByRole('button', { name: 'Type' })).toHaveLength(1);
    expect(within(pending ?? view).getByRole('button', { name: 'Type' })).toBeVisible();
    expect(screen.getAllByRole('button', { name: 'Verdict' })).toHaveLength(1);
    expect(within(second ?? view).getByRole('button', { name: 'Verdict' })).toBeVisible();
  });

  it('fails, for the error screen to show, when the database cannot be reached', async () => {
    harness.getDb.mockResolvedValue({ ok: false, error: { kind: 'database-not-configured' } });
    const AlertsBlock = await blockOfLot('2');

    await expect(AlertsBlock({ playerId: PLAYER })).rejects.toThrow(
      'The alert sheets cannot be read: database-not-configured.',
    );
  });

  it('[IHM-61] passes the WCAG 2.2 AA rules with sheets and empty', async () => {
    await sheet({ hoursAgo: 1, isLate: true, gameDay: '2026-11-10' });
    await sheet({ hoursAgo: 2, isPending: true });
    const withSheets = await openBlock();

    await expect(axe.run(withSheets, WCAG_22_AA)).resolves.toHaveProperty('violations', []);

    const empty = await openBlock(OTHER_PLAYER);

    await expect(axe.run(empty, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });
});
