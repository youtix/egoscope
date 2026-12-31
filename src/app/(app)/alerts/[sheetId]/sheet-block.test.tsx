import { render, screen } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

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
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { SheetBlock } from './sheet-block';

import type { getDb } from '@/lib/db';

// The database that `getDb()` gives the block: each test serves one of its own.
const harness = vi.hoisted(() => ({ getDb: vi.fn<typeof getDb>() }));

vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDb: harness.getDb,
}));

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const NOT_FOUND = 'NEXT_HTTP_ERROR_FALLBACK;404';
const SEASON = '2024-25';
// The example of 09: the game of Wednesday 18 November 2026 at 01:30 Paris time, read 3 h 20
// before its tip-off.
const TIP_OFF = toEpochMs(Date.UTC(2026, 10, 18, 0, 30));
const BEFORE_TIP_OFF_MS = 12_000_000;
const AT = toEpochMs(TIP_OFF - BEFORE_TIP_OFF_MS);

/** A database of the test's own, which the block reaches through `getDb()` on a clock fixed at AT, with an open sheet that expects the game of the example. */
async function servedSheet(): Promise<number> {
  onTestFinished(installFakeClock(fixedClock(AT)));
  const { db, close } = await createTestDatabase();
  onTestFinished(close);
  harness.getDb.mockResolvedValue({ ok: true, db });
  await insertEventType(db);
  const season = await insertLeagueSeason(db, SEASON);
  const [gameId = null] = season.values();
  const { id: playerId } = await insertPlayer(db);
  const sheet = await insertAlertSheet(db, { playerId });
  const section = await insertSheetSection(db, { alertSheetId: sheet.id });
  await insertSheetSnapshot(db, { owner: { sectionId: section.id } });
  await insertExpectedGame(db, {
    alertSheetId: sheet.id,
    gameId,
    overrides: { scheduledStartAt: new Date(TIP_OFF), isStartTimeTbd: false },
  });
  return sheet.id;
}

describe('SheetBlock', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[IHM-34] shows the sheet as it is stored, with the time remaining before tip-off at the time of the request', async () => {
    const sheetId = await servedSheet();

    const { container } = render(await SheetBlock({ sheetId }));

    expect(
      screen.getByRole('heading', { level: 2, name: `Sheet no. ${String(sheetId)}` }),
    ).toBeVisible();
    expect(screen.getByRole('link', { name: 'Ansel Varga' })).toBeVisible();
    expect(
      screen.getByText('Wednesday 18 November 2026, 01:30 Paris time — Tuesday evening in the US'),
    ).toBeVisible();
    expect(screen.getByText('in 3 h 20')).toBeVisible();
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[CL-IHM-19] is a missing page for a number that no sheet has', async () => {
    const sheetId = await servedSheet();

    await expect(SheetBlock({ sheetId: sheetId + 1 })).rejects.toMatchObject({
      digest: NOT_FOUND,
    });
  });

  it('cannot show a sheet while the database cannot be read, and names the kind of the failure alone', async () => {
    harness.getDb.mockResolvedValue({ ok: false, error: { kind: 'database-not-configured' } });

    await expect(SheetBlock({ sheetId: 1 })).rejects.toThrow(
      new Error('The alert sheet page cannot reach the database: database-not-configured.'),
    );
  });
});
