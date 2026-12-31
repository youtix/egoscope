// Lot 1 as a whole, on a phone: from a first start to the reading of a profile, on a server of
// its own whose database is empty when the run starts. Each step, a leg, is a file of its own,
// which knows no other; this file alone knows their order. The journey seeds the reference data
// alone: the owner and the scheduler write everything else. The clocks are fixed, so that it
// reads the same season of the invented league on any date.
import { expect, test } from '../fixtures/test';
import { startClocks } from '../fixtures/ticks';
import { addPlayer } from './add-player';
import { setLeagueBaseline } from './baseline-setting';
import { readFirstStart } from './first-start';
import { importResult } from './import-result';
import { readResults } from './read-results';
import { requestBacktest } from './request-backtest';
import { runScheduledWork } from './scheduled-work';
import { validateTypes } from './validate-types';

import type { Page } from '@playwright/test';

// Half an hour after the last refresh of the invented league, in the middle of its third season,
// and an hour before the next daily update of the statistics, at 15:00 in Paris: the ticks of
// the whole journey stay under that hour, since that update fills the birthdays by itself.
const JOURNEY_STARTS_AT = '2026-11-08T13:00:00Z';
// The time of the whole journey, every screen of it checked by the accessibility watch.
const MINUTE_MS = 60_000;
// The fixed part: its screens but those of the import, a minute and a half on a busy machine.
const SCREENS_MS = 90_000;
// What e2e/backtest-import.spec.ts gives one import, whose long preview the watch checks: twice
// the thirty seconds of a test of Playwright.
const IMPORT_MS = MINUTE_MS;
// The most that a wait for the scheduler takes, four ticks of twenty seconds: three legs wait
// for its work, so that the failure of one comes before the end of the journey's time.
const SCHEDULED_WORK_MS = 80_000;
const SCHEDULED_WORKS = 3;
const WHOLE_JOURNEY_MS = SCREENS_MS + IMPORT_MS + SCHEDULED_WORKS * SCHEDULED_WORK_MS;
const NOT_FOUND = 404;
// What Lot 1 shows in its navigation bar, where Home also carries the number of items to do,
// and in its More menu.
const NAVIGATION_BAR = [/^Home\b/u, 'Players', 'Types', 'More'];
const MORE_MENU = [
  'Backtest requests',
  'Profiles',
  'Settings',
  'App status',
  'Activity journal',
  'Method and limits',
  'Help',
];
// The addresses of five screens of Lot 2, which the Lot 1 build does not serve.
const LOT_2_ADDRESSES = [
  '/alerts',
  '/detected-events',
  '/validation',
  '/collection',
  '/settings/notifications',
];

/** Reads the More menu, which lists Lot 1 alone, then asks for screens of Lot 2, not found. */
async function readLot1Scope(page: Page): Promise<void> {
  await page.getByRole('navigation').getByRole('link', { name: 'More', exact: true }).click();
  await expect(page).toHaveURL('/more');
  await expect(page.getByRole('main').getByRole('link')).toHaveText(MORE_MENU);
  for (const address of LOT_2_ADDRESSES) {
    const answer = await page.request.get(address);
    expect(answer.status(), address).toBe(NOT_FOUND);
  }
}

test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

test.describe('the Lot 1 journey', () => {
  test('[CA-VUE-06] [VUE-06] [CA-VUE-05] [CA-JOU-04] [JOU-06] [JOU-25] [IHM-22] [IHM-30] [IHM-39] [IHM-40] [IHM-41] [IHM-42] [STA-41] [TRV-65] goes from a first start to the reading of a calculated profile with Lot 1 alone: a player added, two types validated, a backtest requested, its result pasted and saved, the scheduled work done, and each case opened to its source', async ({
    page,
  }) => {
    test.setTimeout(WHOLE_JOURNEY_MS);
    await startClocks(page, JOURNEY_STARTS_AT);
    const bar = page.getByRole('navigation').getByRole('link');

    await test.step('opens the app for the first time', async () => readFirstStart(page));

    await expect(bar).toHaveText(NAVIGATION_BAR);

    const player = await test.step('adds a player', async () => addPlayer(page));

    await expect(bar).toHaveText(NAVIGATION_BAR);

    await test.step('sets the baseline of the league', async () => setLeagueBaseline(page));

    await expect(bar).toHaveText(NAVIGATION_BAR);

    const validatedTypes = await test.step('validates two types', async () => validateTypes(page));

    await expect(bar).toHaveText(NAVIGATION_BAR);

    const requestId = await test.step('requests a backtest and copies its prompt', async () =>
      requestBacktest(page, player.name));

    await expect(bar).toHaveText(NAVIGATION_BAR);

    const imported = await test.step('imports the result', async () =>
      importResult(page, { player, requestId }));

    await expect(bar).toHaveText(NAVIGATION_BAR);

    await test.step('lets the scheduled work run', async () =>
      runScheduledWork(page, {
        eventType: imported.eventType,
        validCaseCount: imported.events.length,
      }));

    await expect(bar).toHaveText(NAVIGATION_BAR);

    await test.step('reads the results', async () =>
      readResults(page, { ...imported, player: player.name, validatedTypes }));

    await expect(bar).toHaveText(NAVIGATION_BAR);

    await test.step('finds Lot 1 alone', async () => readLot1Scope(page));
  });
});
