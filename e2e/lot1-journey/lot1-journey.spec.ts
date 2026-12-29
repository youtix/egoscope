// Lot 1 as a whole, on a phone: from a first start to the reading of a profile, on a server of
// its own whose database is empty when the run starts. Each step, a leg, is a file of its own,
// which knows no other; this file alone knows their order. Three legs are stand-ins, which seed
// what a screen that is not built yet will produce, and say so on their first line.
//
// Three requirements wait for the task that replaces the last stand-ins, and the title does not
// cite them. IHM-30: no import is saved, so no progress shows. JOU-25: the player page read here
// is that of a seeded player, not of the one the owner added. VUE-06: Lot 1 is not walked from
// the addition of a player to the reading of that same player's profile.
import { expect, test } from '../fixtures/test';
import { addPlayer } from './add-player';
import { readFirstStart } from './first-start';
import { importResult } from './import-result';
import { readResults } from './read-results';
import { requestBacktest } from './request-backtest';
import { runScheduledWork } from './scheduled-work';
import { validateTypes } from './validate-types';

import type { Page } from '@playwright/test';

// The time of the whole journey, every screen of it checked by the accessibility watch: three
// times Playwright's thirty seconds.
const WHOLE_JOURNEY_MS = 90_000;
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
  test('[IHM-39] [IHM-40] [IHM-41] [TRV-65] goes from a first start to the reading of a profile: a player, two types, a request, its prompt copied, the way back to paste its result, a tick and the results', async ({
    page,
    request,
    instance,
  }) => {
    test.setTimeout(WHOLE_JOURNEY_MS);
    const bar = page.getByRole('navigation').getByRole('link');

    await test.step('opens the app for the first time', async () => readFirstStart(page));

    await expect(bar).toHaveText(NAVIGATION_BAR);

    const player = await test.step('adds a player', async () => addPlayer(page));

    await expect(bar).toHaveText(NAVIGATION_BAR);

    await test.step('validates two types', async () => validateTypes(page));

    await expect(bar).toHaveText(NAVIGATION_BAR);

    await test.step('requests a backtest and copies its prompt', async () =>
      requestBacktest(page, player));

    await expect(bar).toHaveText(NAVIGATION_BAR);

    const results = await test.step('imports the result', async () => importResult(page, instance));

    await expect(bar).toHaveText(NAVIGATION_BAR);

    await test.step('lets the scheduled work run', async () => runScheduledWork(request));

    await expect(bar).toHaveText(NAVIGATION_BAR);

    await test.step('reads the results', async () => readResults(page, results));

    await expect(bar).toHaveText(NAVIGATION_BAR);

    await test.step('finds Lot 1 alone', async () => readLot1Scope(page));
  });
});
