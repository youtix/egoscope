import { render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase } from '@/lib/db';
import { setParam } from '@/lib/params';
import { DATABASE_TEST_TIMEOUT_MS } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import type { SaveState } from './form-fields';
import type { Database, DatabaseResult } from '@/lib/db';
import type { ParamChange } from '@/lib/params';

// The guard proves itself on a database of its own (screen-guard.test.ts): the page owns the
// path it passes, that it calls the guard first, and that a refusal of the guard stops it. The
// same functions serve every copy of the modules that a test loads afresh.
// The two Server Actions stand in for the real ones, which actions.test.ts proves: the page
// owns the version of each setting that its forms send them.
const harness = vi.hoisted(() => ({
  getDb: vi.fn<() => Promise<DatabaseResult>>(),
  guardScreen: vi.fn(),
  saveTimeZone: vi.fn<(previous: SaveState, formData: FormData) => Promise<SaveState>>(),
  saveResearchToolAddress: vi.fn<(previous: SaveState, formData: FormData) => Promise<SaveState>>(),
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
  saveTimeZone: harness.saveTimeZone,
  saveResearchToolAddress: harness.saveResearchToolAddress,
}));

// Wednesday 18 November 2026, 09:30 UTC: 10:30 in Paris, 04:30 in New York.
const SAVED_AT = toEpochMs(Date.UTC(2026, 10, 18, 9, 30));
const NO_PARAMS = Promise.resolve({});
const NEW_YORK = 'New York time, zone America/New_York';
const COLLECTION_LINES = [
  'News collection at 16:30 and 23:00 New York time',
  'Event detection after each news collection',
];
const REMINDER = 'The collection times set the share of tracked cases recorded before tip-off.';

/** The page, loaded afresh for `lot`, the active lot. */
async function pageOfLot(lot: '1' | '2') {
  vi.stubEnv('EGOSCOPE_LOT', lot);
  vi.resetModules();
  const { default: DisplayPage } = await import('./page');
  return DisplayPage;
}

/** A device with an open session, and a database of its own that the page reads. */
async function signedIn(): Promise<Database> {
  harness.guardScreen.mockResolvedValue({
    id: 4,
    device: 'Phone',
    openedAt: SAVED_AT,
    passwordStatus: 'chosen',
  });
  const database = await createTestDatabase();
  onTestFinished(database.close);
  harness.getDb.mockResolvedValue({ ok: true, db: database.db });
  return database.db;
}

/** The page rendered with the address's `searchParams`, in `lot`. */
async function renderPage(
  searchParams: Promise<Record<string, string | string[] | undefined>> = NO_PARAMS,
  lot: '1' | '2' = '1',
): Promise<void> {
  const DisplayPage = await pageOfLot(lot);
  render(await DisplayPage({ params: NO_PARAMS, searchParams }));
}

/** Saves `change` as another device would. */
async function saveSetting(
  db: Database,
  change: ParamChange<'display.timeZone' | 'display.researchToolUrl'>,
): Promise<void> {
  const saved = await db.transaction(async (tx) => setParam(tx, change));
  expect(saved.ok).toBe(true);
}

/** The fields that each call of `action` was sent. */
const sentTo = (action: typeof harness.saveTimeZone) =>
  action.mock.calls.map(([, formData]) => Object.fromEntries(formData));

/** The announcement of New York time, opened from the zone list. */
async function announceNewYork(): Promise<HTMLElement> {
  const user = userEvent.setup();
  await user.selectOptions(screen.getByRole('combobox', { name: 'Time zone' }), NEW_YORK);
  await user.click(screen.getByRole('button', { name: 'Change the time zone' }));
  return screen.findByRole('alertdialog', { name: 'Change the time zone to New York time?' });
}

describe('DisplayPage', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[IHM-14] [IHM-44] checks the session, then shows Paris time chosen, no research tool address and no change yet', async () => {
    await signedIn();

    await renderPage();

    expect(harness.guardScreen).toHaveBeenCalledExactlyOnceWith('/settings/display');
    const zone = screen.getByRole('combobox', { name: 'Time zone' });
    expect(zone).toHaveValue('Europe/Paris');
    expect(within(zone).getByRole('option', { selected: true })).toHaveTextContent(
      'Paris time, zone Europe/Paris',
    );
    expect(screen.getByRole('definition')).toHaveTextContent('Never changed');
    expect(screen.getByRole('textbox', { name: 'Research tool address' })).toHaveValue('');
  });

  it('[IHM-14] [CL-IHM-04] names the instant it shows in the zone saved, at the next render', async () => {
    const db = await signedIn();
    const restoreClock = installFakeClock(fixedClock(SAVED_AT));
    onTestFinished(restoreClock);
    await db.transaction(async (tx) =>
      setParam(tx, { key: 'display.timeZone', value: 'America/New_York', expectedVersion: 0 }),
    );
    await db.transaction(async (tx) =>
      setParam(tx, {
        key: 'display.researchToolUrl',
        value: 'https://research.example/start',
        expectedVersion: 0,
      }),
    );

    await renderPage();

    expect(screen.getByRole('combobox', { name: 'Time zone' })).toHaveValue('America/New_York');
    expect(screen.getByRole('term')).toHaveTextContent('Time zone last changed');
    expect(screen.getByRole('definition')).toHaveTextContent(
      'Wednesday 18 November 2026, 04:30 New York time',
    );
    expect(screen.getByRole('textbox', { name: 'Research tool address' })).toHaveValue(
      'https://research.example/start',
    );
  });

  it('[CL-IHM-05] chooses at first the zone that the address asks for', async () => {
    await signedIn();

    await renderPage(Promise.resolve({ zone: 'America/New_York' }));

    expect(screen.getByRole('combobox', { name: 'Time zone' })).toHaveValue('America/New_York');
  });

  it('[CL-IHM-05] ignores, silently, a zone in the address that is no zone', async () => {
    await signedIn();

    await renderPage(Promise.resolve({ zone: 'Europe/Atlantis' }));

    expect(screen.getByRole('combobox', { name: 'Time zone' })).toHaveValue('Europe/Paris');
  });

  it('[TRV-27] announces the clock times of Lot 1 in the new zone, without the collection', async () => {
    await signedIn();
    await renderPage();

    const dialog = await announceNewYork();

    expect(
      within(dialog)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toStrictEqual([
      'Schedule and statistics update from 15:00, with its cut-off at 20:00 New York time',
      'Data purge at 04:00 New York time',
      'Backup Monday at 05:00 New York time',
    ]);
    expect(within(dialog).queryByText(REMINDER)).not.toBeInTheDocument();
  });

  it('[CA-TRV-40] [TRV-27] [CL-TRV-09] in Lot 2, announces collection and detection at 16:30 and 23:00 New York time, and what these times set', async () => {
    await signedIn();
    await renderPage(NO_PARAMS, '2');

    const dialog = await announceNewYork();

    expect(
      within(dialog)
        .getAllByRole('listitem')
        .slice(-2)
        .map((item) => item.textContent),
    ).toStrictEqual(COLLECTION_LINES);
    expect(within(dialog).getByText(REMINDER)).toBeVisible();
  });

  it('[CL-IHM-18] sends with each save the version of its setting that the screen read', async () => {
    const db = await signedIn();
    await saveSetting(db, { key: 'display.timeZone', value: 'Asia/Tokyo', expectedVersion: 0 });
    await saveSetting(db, { key: 'display.timeZone', value: 'Europe/Paris', expectedVersion: 1 });
    await saveSetting(db, {
      key: 'display.researchToolUrl',
      value: 'https://research.example/start',
      expectedVersion: 0,
    });
    harness.saveTimeZone.mockResolvedValue({ saved: true });
    harness.saveResearchToolAddress.mockResolvedValue({ saved: true });
    await renderPage();
    const user = userEvent.setup();

    await announceNewYork();
    await user.click(screen.getByRole('button', { name: 'Save the new time zone' }));
    const address = screen.getByRole('textbox', { name: 'Research tool address' });
    await user.clear(address);
    await user.type(address, 'https://research.example/next');
    await user.click(screen.getByRole('button', { name: 'Save the address' }));

    await waitFor(() => {
      expect(harness.saveResearchToolAddress).toHaveBeenCalledOnce();
    });
    expect(sentTo(harness.saveTimeZone)).toStrictEqual([
      { zone: 'America/New_York', version: '2' },
    ]);
    expect(sentTo(harness.saveResearchToolAddress)).toStrictEqual([
      { address: 'https://research.example/next', version: '1' },
    ]);
  });

  it('[TRV-58] reads nothing when the guard refuses the device', async () => {
    harness.guardScreen.mockRejectedValue(new Error('NEXT_REDIRECT'));
    const DisplayPage = await pageOfLot('1');

    await expect(DisplayPage({ params: NO_PARAMS, searchParams: NO_PARAMS })).rejects.toThrow(
      'NEXT_REDIRECT',
    );
    expect(harness.getDb).not.toHaveBeenCalled();
  });

  it('[IHM-14] fails the screen, for the error screen to show, on a server without a database', async () => {
    harness.guardScreen.mockResolvedValue({});
    harness.getDb.mockResolvedValue({ ok: false, error: { kind: 'database-not-configured' } });
    const DisplayPage = await pageOfLot('1');

    await expect(DisplayPage({ params: NO_PARAMS, searchParams: NO_PARAMS })).rejects.toThrow(
      'The server cannot read the display settings: database-not-configured.',
    );
  });
});
