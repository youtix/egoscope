import { expect, test } from './fixtures/test';

import type { APIRequestContext, Locator, Page, Request, Response } from '@playwright/test';

// The screen that the app opens on, which the server also names on a first visit.
const HOME = '/';
const HEALTH = '/api/health';
// A build that the hermetic server, which gives none, never runs.
const ANOTHER_BUILD = 'another-build';
const TEN_MINUTES = 600_000;
// The headers that mark the router's prefetch of a linked screen, and of one of its segments:
// no owner and no timer asks for it.
const PREFETCH_HEADERS = ['next-router-prefetch', 'next-router-segment-prefetch'] as const;
const LAST_UPDATE = /^(?:Never|Source data of \w{3} \d{1,2} \w{3} \d{4}, \d{2}:\d{2})$/u;
const NEW_YORK_OFFER =
  'This device is set to New York time, and the app shows times in Paris time.';

const pathOf = (response: Response): string => new URL(response.url()).pathname;

/** Whether `request` is the router's prefetch of a linked screen. */
const isPrefetch = (request: Request): boolean => {
  const names = new Set(Object.keys(request.headers()));
  return PREFETCH_HEADERS.some((name) => names.has(name));
};

/** Whether `response` answers the router's refresh of Home, not its document nor a prefetch. */
const isRefreshOfHome = (response: Response): boolean =>
  pathOf(response) === HOME &&
  response.request().resourceType() === 'fetch' &&
  !isPrefetch(response.request());

/** Opens Home, and waits for the contact and then the refresh that Home makes as it opens (IHM-04). */
async function openHome(page: Page, open: () => Promise<unknown>): Promise<void> {
  const contacted = page.waitForResponse((response) => pathOf(response) === HEALTH);
  const refreshed = page.waitForResponse(isRefreshOfHome);
  await open();
  await contacted;
  const answer = await refreshed;
  await answer.finished();
}

const banner = (page: Page, text: RegExp | string): Locator =>
  page.getByRole('status').filter({ hasText: text });

/** How far `block` starts from the top of the screen shown, in pixels. */
async function topOf(block: Locator): Promise<number> {
  await expect(block).toBeVisible();
  const box = await block.boundingBox();
  return box?.y ?? NaN;
}

/** Seeds a request to do with its prompt copied, which makes the banner of the request in progress show. */
async function seedRequestInProgress(request: APIRequestContext): Promise<void> {
  const answer = await request.post('/api/test/seed', { data: { scenarios: ['request-to-do'] } });
  expect(answer.ok()).toBe(true);
}

// On this shared server other journeys copy prompts too: these name neither the request in
// progress nor how many there are, and press nothing that hides a banner on every device.
test.describe('Home', () => {
  test.beforeEach(async ({ request }) => {
    await seedRequestInProgress(request);
  });

  test('[IHM-19] opens the import of the request in progress from its banner', async ({ page }) => {
    await page.goto(HOME);

    await banner(page, /^Backtest in progress: /u)
      .getByRole('link', { name: 'Paste result' })
      .click();

    await expect(page).toHaveURL(/\/backtests\/\d+\/import$/u);
  });

  test('[CL-IHM-04] [IHM-19] states the zone of its times once, over a last update in the short form', async ({
    page,
  }) => {
    await page.goto(HOME);

    await expect(page.getByText('Times in Paris time', { exact: true })).toHaveCount(1);
    await expect(
      page.getByRole('main').getByRole('definition').filter({ hasText: LAST_UPDATE }),
    ).toHaveCount(1);
  });

  test('[IHM-19] [IHM-04] asks the server nothing for ten minutes, then reads Home again when the owner asks', async ({
    page,
  }) => {
    await page.clock.install();
    await openHome(page, async () => page.goto(HOME));
    const refresh = page.getByRole('button', { name: 'Refresh Home' });
    await expect(refresh).toBeEnabled();
    const asked: Request[] = [];
    page.on('request', (request) => {
      asked.push(request);
    });

    await page.clock.runFor(TEN_MINUTES);

    expect(
      asked.filter((request) => !isPrefetch(request)).map((request) => request.url()),
    ).toStrictEqual([]);

    const refreshed = page.waitForResponse(isRefreshOfHome);
    await refresh.click();
    const answer = await refreshed;

    expect(answer.ok()).toBe(true);
  });
});

// A device whose zone is not that of the setting, Paris time, which is offered its own.
test.describe('Home on a device in New York time', () => {
  test.use({ timezoneId: 'America/New_York' });

  test.beforeEach(async ({ request }) => {
    await seedRequestInProgress(request);
  });

  test('[IHM-19] [IHM-14] [CL-IHM-05] offers the zone of the device, and opens the display settings with it chosen', async ({
    page,
  }) => {
    await page.goto(HOME);

    await banner(page, NEW_YORK_OFFER)
      .getByRole('link', { name: 'Switch to New York time' })
      .click();

    await expect(page).toHaveURL('/settings/display?zone=America%2FNew_York');
    await expect(page.getByRole('combobox', { name: 'Time zone' })).toHaveValue('America/New_York');
  });

  test('[IHM-19] [IHM-14] [CL-IHM-05] keeps a declined offer hidden on the device after a reload', async ({
    page,
  }) => {
    await page.goto(HOME);
    await banner(page, NEW_YORK_OFFER).getByRole('button', { name: 'Keep Paris time' }).click();
    await expect(banner(page, NEW_YORK_OFFER)).toBeHidden();

    // The server never renders the offer: its absence says something once the page has hydrated,
    // which the refresh of Home as it opens proves.
    await openHome(page, async () => page.reload());

    await expect(page.getByRole('heading', { level: 2, name: 'To do' })).toBeVisible();
    await expect(banner(page, NEW_YORK_OFFER)).toBeHidden();
  });

  // A browser without service workers, where the app reads its new version from the build that
  // /api/health gives: a worker would announce it by itself, from another build of the app that
  // no journey can serve. `serviceWorkers: 'block'` does not make such a browser: it leaves
  // `navigator.serviceWorker` in place, with a registration that gives nothing.
  test.describe('in a browser without service workers', () => {
    test.beforeEach(async ({ page }) => {
      await page.addInitScript(() => {
        Reflect.deleteProperty(Navigator.prototype, 'serviceWorker');
      });
    });

    test('[IHM-19] [IHM-03] shows its blocks in their order, the banner of a new version among them, which reloads the app', async ({
      page,
    }) => {
      await openHome(page, async () => page.goto(HOME));
      await page.route(`**${HEALTH}`, async (route) =>
        route.fulfill({ json: { status: 'ok', version: ANOTHER_BUILD } }),
      );
      const newVersion = banner(page, 'New version available');
      await expect(newVersion).toBeHidden();

      await page.context().setOffline(true);
      await page.context().setOffline(false);
      await expect(newVersion).toBeVisible();

      const tops = await Promise.all(
        [
          page.getByRole('heading', { level: 1, name: 'Home' }),
          banner(page, /^Backtest in progress: /u),
          newVersion,
          banner(page, NEW_YORK_OFFER),
          page.getByRole('heading', { level: 2, name: 'To do' }),
          page.getByText('Last statistics update', { exact: true }),
          page.getByRole('heading', { level: 2, name: 'Getting started' }),
        ].map(async (block) => topOf(block)),
      );
      expect(tops).toStrictEqual(tops.toSorted((left, right) => left - right));

      const loaded = page.waitForEvent('load');
      await newVersion.getByRole('button', { name: 'Reload the app' }).click();
      await loaded;

      // The new document runs the build that the server names at its first contact.
      await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible();
      await expect(newVersion).toBeHidden();
    });
  });
});
