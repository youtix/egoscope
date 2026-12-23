import { render, screen } from '@testing-library/react';
import { redirect } from 'next/navigation';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase } from '@/lib/db';
import { paths } from '@/lib/navigation';
import { DATABASE_TEST_TIMEOUT_MS } from '@/lib/testing';
import { toEpochMs } from '@/lib/time';

import type { SaveState } from './schema';
import type { DatabaseResult } from '@/lib/db';

// The guard proves itself on a database of its own (screen-guard.test.ts): the page owns the
// path it passes, that it calls the guard first, and that a refusal of the guard stops it. The
// same functions serve every copy of the modules that a test loads afresh. The two Server
// Actions stand in for the real ones, which actions.test.ts proves.
const harness = vi.hoisted(() => ({
  getDb: vi.fn<() => Promise<DatabaseResult>>(),
  guardScreen: vi.fn(),
  saveParameter: vi.fn<(previous: SaveState, formData: FormData) => Promise<SaveState>>(),
  restoreDefault: vi.fn<(previous: SaveState, formData: FormData) => Promise<SaveState>>(),
}));
vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDb: harness.getDb,
}));
vi.mock(import('@/lib/navigation'), async (importOriginal) => ({
  ...(await importOriginal()),
  guardScreen: harness.guardScreen,
}));
vi.mock(import('./actions'), () => ({
  saveParameter: harness.saveParameter,
  restoreDefault: harness.restoreDefault,
}));

/** The page, loaded afresh for `lot`, the active lot. */
async function pageOfLot(lot: '1' | '2') {
  vi.stubEnv('EGOSCOPE_LOT', lot);
  vi.resetModules();
  const { default: ParametersPage } = await import('./page');
  return ParametersPage;
}

/** The page of `lot`, rendered for a device with an open session, on a database of its own. */
async function renderPage(lot: '1' | '2'): Promise<void> {
  harness.guardScreen.mockResolvedValue({
    id: 4,
    device: 'Phone',
    openedAt: toEpochMs(Date.UTC(2026, 10, 18, 9, 30)),
    passwordStatus: 'chosen',
  });
  const database = await createTestDatabase();
  onTestFinished(database.close);
  harness.getDb.mockResolvedValue({ ok: true, db: database.db });
  const ParametersPage = await pageOfLot(lot);
  render(await ParametersPage());
}

describe('the parameters page', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[TRV-34] [CL-IHM-23] guards /settings/parameters, then lists the parameters of Lot 1 and none of Lot 2', async () => {
    await renderPage('1');

    expect(harness.guardScreen).toHaveBeenLastCalledWith('/settings/parameters');
    expect(screen.getByRole('heading', { level: 1, name: 'Parameters' })).toBeVisible();
    expect(screen.getByRole('heading', { level: 3, name: 'Maximum active players' })).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'Quiet hours' })).not.toBeInTheDocument();
  });

  it('[TRV-34] [CL-IHM-23] lists the parameters of Lot 2 once it runs', async () => {
    await renderPage('2');

    expect(harness.guardScreen).toHaveBeenLastCalledWith('/settings/parameters');
    expect(screen.getByRole('button', { name: 'Quiet hours' })).toBeVisible();
  });

  it('[TRV-58] reads nothing when the guard sends the device elsewhere', async () => {
    harness.getDb.mockClear();
    // The guard sends the device away once it has read its session, as the real one does.
    harness.guardScreen.mockImplementation(async () => {
      await Promise.resolve();
      redirect(paths.logIn('/settings/parameters'));
    });
    const ParametersPage = await pageOfLot('1');

    await expect(ParametersPage()).rejects.toThrow('NEXT_REDIRECT');
    expect(harness.guardScreen).toHaveBeenLastCalledWith('/settings/parameters');
    expect(harness.getDb).not.toHaveBeenCalled();
  });

  it('[IHM-14] fails the screen, for the error screen to show, on a server without a database', async () => {
    harness.guardScreen.mockResolvedValue({});
    harness.getDb.mockResolvedValue({ ok: false, error: { kind: 'database-not-configured' } });
    const ParametersPage = await pageOfLot('1');

    await expect(ParametersPage()).rejects.toThrow(
      'The server cannot read the parameters: database-not-configured.',
    );
  });
});
