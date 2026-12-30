// The journey of the "Backtest in progress" banner of Home (IHM-40, CL-IHM-13), which runs in
// the account project because "Later" hides the banner for the whole installation, and no
// instance isolates that. It runs after every journey of a lower number and logs in with the
// password that the access journeys leave. Its first two tests leave the banner shown, its
// third hides it, and the banner stays hidden after this journey: the app has no way to undo
// "Later". So each test moves the server's clock forward before it makes its copies, past any
// "Later" left at the instant at which the clock stands, and a later journey of this project
// that needs the banner does the same. The exact count, the choice of the most recent request
// and the return at the next copy are proved against a database in
// src/app/(app)/in-progress-banner.test.tsx, not here.
import { expect, test } from '../fixtures/test';
import { logInAsOwner } from './account-state';

import type { APIRequestContext, Page } from '@playwright/test';

/**
 * How far each test moves the server's clock before it copies its prompts: the banner shows
 * only for a copy made strictly after the instant of the latest "Later".
 */
const PAST_THE_LATEST_LATER_MS = 60_000;

/** Moves the server's clock forward, as account-state.ts asks before a state compared with it. */
async function movePastTheLatestLater(request: APIRequestContext): Promise<void> {
  const answer = await request.post('/api/test/clock', {
    data: { advanceMs: PAST_THE_LATEST_LATER_MS },
  });
  expect(answer.status(), 'The clock control refused the command').toBe(200);
}

/** The banner of Home, whose text starts with "Backtest in progress". */
const bannerOf = (page: Page) =>
  page.getByRole('status').filter({ hasText: 'Backtest in progress' });

/** Waits until the worker that the app registers by itself is active. */
async function appWorkerReady(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
}

/** The paths of the screens of which the device keeps a copy. */
async function keptCopies(page: Page): Promise<string[]> {
  return page.evaluate(async () => {
    const copies = await globalThis.caches.open('egoscope-screens');
    const requests = await copies.keys();
    return requests.map((request) => new URL(request.url).pathname);
  });
}

test.describe('the backtest in progress banner', () => {
  test.beforeEach(async ({ request }) => {
    await movePastTheLatestLater(request);
  });

  test('[IHM-40] [CL-IHM-13] [IMP-01] names the request copied last, with the others in progress, and opens it to paste its result', async ({
    page,
    instance,
  }) => {
    const { second } = await instance.seed('own-copied-requests');
    await logInAsOwner(page);

    const banner = bannerOf(page);
    await expect(banner).toContainText(second.player.name);
    await expect(banner).toContainText('other request');
    await banner.getByRole('link', { name: 'Paste result' }).click();

    await expect(page).toHaveURL(`/backtests/${String(second.request.id)}/import`);
  });

  test('[IHM-40] [IHM-57] [IHM-58] shows the banner offline from the copy of Home that the device keeps', async ({
    page,
    instance,
  }) => {
    const { second } = await instance.seed('own-copied-requests');
    await logInAsOwner(page);
    await expect(bannerOf(page)).toContainText(second.player.name);
    await appWorkerReady(page);
    // Opened with the worker in control, Home is kept on the device with its banner. The
    // login left Home open, and the refresh that Home makes as it opens (IHM-04) may still
    // be on its way: one that the opening below aborts turns into a browser navigation to
    // Home, which interrupts that opening, so the test opens Home again until one holds.
    await expect(async () => {
      await page.goto('/');
    }).toPass();
    await expect(bannerOf(page)).toContainText(second.player.name);
    await expect.poll(async () => keptCopies(page)).toContain('/');

    await page.context().setOffline(true);
    // The network cut may catch the refresh that the opening above started, which then
    // fails over to a browser navigation to Home, so the test opens Home until one holds.
    await expect(async () => {
      await page.goto('/');
    }).toPass();

    await expect(page.getByRole('status').filter({ hasText: /^Offline/u })).toBeVisible();
    await expect(bannerOf(page)).toContainText(second.player.name);
    await expect(bannerOf(page).getByRole('link', { name: 'Paste result' })).toBeVisible();
    // "Later" needs the server, so the copy of Home says it is unavailable, and why.
    const later = bannerOf(page).getByRole('button', { name: 'Later' });
    await expect(later).toBeDisabled();
    await expect(later).toHaveAccessibleDescription(
      'Unavailable offline: connect to the internet to do this.',
    );

    await page.context().setOffline(false);
    await expect(page.getByText(/^Offline/u)).toBeHidden();
    await expect(later).toBeEnabled();
  });

  test('[IHM-40] [CL-IHM-13] hides the banner on every device with "Later"', async ({
    page,
    browser,
    accessibility,
    instance,
  }) => {
    const { second } = await instance.seed('own-copied-requests');
    await logInAsOwner(page);
    await expect(bannerOf(page)).toContainText(second.player.name);

    await page.getByRole('button', { name: 'Later' }).click();

    await expect(bannerOf(page)).toHaveCount(0);
    // Another device reads the same stored state.
    const another = await browser.newContext();
    const anotherPage = await another.newPage();
    await accessibility.watch(anotherPage);
    await logInAsOwner(anotherPage);
    await expect(anotherPage.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible();
    await expect(bannerOf(anotherPage)).toHaveCount(0);
    await another.close();
  });
});
