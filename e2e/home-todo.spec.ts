import { expect, test } from './fixtures/test';

import type { Locator, Page } from '@playwright/test';

// The screen that the app opens on, for the signed-in owner of every test's browser context.
const HOME = '/';
// A main screen, which stays readable offline, from which the journey reaches Home by the bar.
const PLAYERS = '/players';
// Soren Vail, the ninth invented player, whose request to do the `request-to-do` scenario
// seeds with its prompt copied.
const SOREN = 'Soren Vail';
// The banner over a copy, its date and time in the owner's zone: "Offline — data from Thu
// 26 Nov 2026 at 14:03".
const OFFLINE_COPY = /^Offline — data from \w{3} \d{1,2} \w{3} \d{4} at \d{2}:\d{2}$/u;

/** The item of the requests to do that links to the request of Soren Vail. */
const sorenItem = (page: Page): Locator =>
  page.getByRole('listitem').filter({ has: page.getByRole('link', { name: SOREN, exact: true }) });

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

// On this shared server, the journey finds by name the request that it seeded, and only
// reads: it presses neither "Hide" nor "Not now".
test.describe('the to-do list of Home', () => {
  test.beforeEach(async ({ request }) => {
    const answer = await request.post('/api/test/seed', { data: { scenarios: ['request-to-do'] } });
    expect(answer.ok()).toBe(true);
  });

  test('[IHM-20] shows the request to do, marked as its prompt copied, and opens its request', async ({
    page,
  }) => {
    await page.goto(HOME);

    await expect(page.getByRole('heading', { level: 2, name: 'To do' })).toBeVisible();
    const item = sorenItem(page);
    await expect(item).toContainText('Prompt copied');
    await expect(item.getByRole('definition')).toContainText(['Initial request']);

    await item.getByRole('link', { name: SOREN, exact: true }).click();

    await expect(page).toHaveURL(/\/backtests\/\d+$/u);
    await expect(page.getByRole('link', { name: SOREN })).toBeVisible();
  });

  test('[IHM-20] [IHM-57] shows the to-do list offline, from the copy that the device keeps, under the banner that dates it', async ({
    page,
  }) => {
    await page.goto(PLAYERS);
    await appWorkerReady(page);
    await page
      .getByRole('navigation')
      .getByRole('link', { name: /^Home\b/u })
      .click();
    await expect(page).toHaveURL(HOME);
    await expect(sorenItem(page)).toContainText('Prompt copied');
    await expect.poll(async () => keptCopies(page)).toContain(HOME);

    await page.context().setOffline(true);
    await page.goto(HOME);

    await expect(page.getByRole('status').filter({ hasText: /^Offline/u })).toHaveText(
      OFFLINE_COPY,
    );
    await expect(sorenItem(page)).toContainText('Prompt copied');
    await expect(
      page.getByRole('heading', { level: 3, name: 'Backtest requests to do' }),
    ).toBeVisible();
  });
});
