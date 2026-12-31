import { expect, test } from '../fixtures/sweep-test';
import { MISSING_ITEM, openUnknown, visit, WATCHED_ASSERTION_MS } from './crawl';
import { LOT_1_ROUTES, LOT_2_ROUTES, OBJECT_ROUTES } from './routes';

import type { Lot1Route } from './routes';
import type { Page, Request } from '@playwright/test';

const NOT_FOUND = 404;
// Ten minutes of the page's own clock, during which no screen asks the server anything.
const TEN_MINUTES = '10:00';
// A hermetic control that changes nothing, whose request closes the ten minutes.
const PING = '/api/test/ping';
// The device's check that it has a connection, as the app opens (IHM-04).
const HEALTH = '/api/health';
// The scenario that sets the page size of the lists to ten and writes eleven players, each with a
// request to do, so that the players and the requests have a second page.
const WORLD = 'interface-lot1-world';
// Where the files of the build are served. They carry no data, and the router loads the scripts of
// a screen after it has prefetched it, without a prefetch header: no timer of the app asks them.
const BUILD_FILES = '/_next/static/';
// The accessibility watch reads a long screen several times in its test: the parameters, and Home,
// which shows its whole to-do list. Three times Playwright's thirty seconds.
const ROUTE_TEST_MS = 90_000;
// The headers that mark the router's prefetch of a linked screen, or of one of its segments,
// which no timer starts.
const PREFETCH_HEADERS = ['next-router-prefetch', 'next-router-segment-prefetch'];
// The entries of the Lot 1 navigation bar; Home also carries the number of items to do (IHM-20).
const HOME_ENTRY = /^Home\b/u;
const BAR = [HOME_ENTRY, 'Players', 'Types', 'More'];
// The six sections that the to-do list of Home may hold in Lot 1 (IHM-20).
const TO_DO_SECTION =
  /^(?:Backtest requests to do|Proposed supplementary requests|Incidents|Players|Proposed types|Events and cases to review)$/u;

const HOME: Lot1Route = { name: 'home', heading: 'Home', address: '/' };
// The route whose address the small documents of the tests of the checks take, and its title.
const HELP: Lot1Route = { name: 'help', heading: 'Help', address: '/help' };
const TITLE = '<header><h1>Help</h1></header>';

const isPrefetch = (request: Request): boolean => {
  const names = new Set(Object.keys(request.headers()));
  return PREFETCH_HEADERS.some((name) => names.has(name));
};

/**
 * The paths that the page asks the server for while ten minutes of its clock pass, prefetches and
 * files of the build left out, then that of a request of the test's own: the browser reports a
 * request some time after the page sends it, in their order, so once this one is answered none
 * before it is missing.
 */
async function askedInTenMinutes(page: Page): Promise<readonly string[]> {
  const asked: Request[] = [];
  page.on('request', (request) => {
    asked.push(request);
  });
  await page.clock.runFor(TEN_MINUTES);
  await page.evaluate(async (address) => {
    await fetch(address);
  }, PING);
  return asked
    .filter((request) => !isPrefetch(request))
    .map((request) => new URL(request.url()).pathname)
    .filter((path) => !path.startsWith(BUILD_FILES));
}

/** The links of the navigation bar: the link to Home tells it from the pager of a list. */
const barLinks = (page: Page) =>
  page
    .getByRole('navigation')
    .filter({ has: page.getByRole('link', { name: HOME_ENTRY }) })
    .getByRole('link');

/** Serves, at the address of Help, a document whose `<main>` holds `main`, then runs `script`. */
async function serve(page: Page, main: string, script = ''): Promise<void> {
  await page.route(HELP.address, async (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><html lang="en"><head><title>Help</title></head><body><main>${main}</main><script>${script}</script></body></html>`,
    }),
  );
}

test.describe('the Lot 1 routes', () => {
  test.describe.configure({ timeout: ROUTE_TEST_MS });

  test.beforeAll(async ({ request }) => {
    const answer = await request.post('/api/test/seed', { data: { scenarios: [WORLD] } });
    expect(answer.ok()).toBe(true);
  });

  for (const route of LOT_1_ROUTES) {
    test(`[IHM-64] [IHM-04] shows the built screen "${route.heading}" at ${route.address}, inside the Lot 1 navigation, and asks the server nothing for ten minutes`, async ({
      page,
      instance,
    }) => {
      await page.clock.install();
      // The contact as the app opens, which no timer starts (IHM-04).
      const contacted = page.waitForResponse(
        (response) => new URL(response.url()).pathname === HEALTH,
      );
      const { address, kind } = await visit(page, instance.seed, route);
      expect(kind, `${address} still shows a placeholder`).toBe('built');
      await contacted;
      await expect(barLinks(page)).toHaveText(BAR, { timeout: WATCHED_ASSERTION_MS });

      expect(await askedInTenMinutes(page)).toStrictEqual([PING]);
    });
  }
});

test.describe('the Lot 2 parts, which Lot 1 does not show', () => {
  // The reference data, whose nine candidate types wait for the owner's validation.
  test.beforeEach(async ({ request }) => {
    const answer = await request.post('/api/test/seed', { data: { scenarios: [] } });
    expect(answer.ok()).toBe(true);
  });

  test('[IHM-64] lists the seven entries of Lot 1 in the More menu', async ({ page }) => {
    await page.goto('/more');

    await expect(page.getByRole('main').getByRole('link')).toHaveText([
      'Backtest requests',
      'Profiles',
      'Settings',
      'App status',
      'Activity journal',
      'Method and limits',
      'Help',
    ]);
  });

  test('[IHM-64] shows no notifications in Settings', async ({ page }) => {
    await page.goto('/settings');

    // Help comes after the place of Notifications.
    await expect(page.getByRole('heading', { level: 2, name: 'Help' })).toBeVisible();
    await expect(page.getByRole('main').getByText('Notifications')).toHaveCount(0);
  });

  test('[IHM-64] shows no alert, no detected event and no tracked case on the player page', async ({
    page,
    instance,
  }) => {
    const { player } = await instance.seed('own-player-with-cases');
    await visit(page, instance.seed, {
      name: 'player',
      heading: 'Player page',
      address: `/players/${player.id}`,
    });

    await expect(page.getByRole('heading', { level: 2, name: player.name })).toBeVisible();
    await expect(
      page.getByRole('heading', { level: 2, name: 'Events', exact: true }),
    ).toBeVisible();
    for (const name of ['Alerts', 'Detected events', 'Tracked cases']) {
      await expect(page.getByRole('heading', { name })).toHaveCount(0);
    }
  });

  test('[IHM-64] shows no alert on Home, and only the sections of Lot 1 in its to-do list', async ({
    page,
    instance,
  }) => {
    test.setTimeout(ROUTE_TEST_MS);
    await visit(page, instance.seed, HOME);

    await expect(page.getByRole('heading', { level: 3, name: 'Proposed types' })).toBeVisible({
      timeout: WATCHED_ASSERTION_MS,
    });
    await expect(page.getByRole('heading', { name: 'Alerts' })).toHaveCount(0, {
      timeout: WATCHED_ASSERTION_MS,
    });
    const sections = await page
      .getByRole('main')
      .getByRole('region')
      .getByRole('heading', { level: 3 })
      .all();
    for (const section of sections) {
      await expect(section).toHaveAccessibleName(TO_DO_SECTION, { timeout: WATCHED_ASSERTION_MS });
    }
  });

  for (const { address } of LOT_2_ROUTES) {
    test(`[IHM-64] answers not found at ${address}, inside the Lot 1 navigation`, async ({
      page,
    }) => {
      const response = await page.goto(address);

      expect(response?.status()).toBe(NOT_FOUND);
      await expect(page.getByRole('main')).toMatchAriaSnapshot(MISSING_ITEM);
      await expect(barLinks(page)).toHaveText(BAR);
    });
  }
});

test.describe('an identifier that matches nothing', () => {
  for (const route of OBJECT_ROUTES) {
    test(`[CL-IHM-19] shows the one page of a missing item in place of "${route.heading}" at ${route.unknownAddress}, once that screen is built`, async ({
      page,
      instance,
    }) => {
      const visited = await visit(page, instance.seed, route);

      const expected = await openUnknown(page, route, visited);

      await expect(page.getByRole('main')).toMatchAriaSnapshot(expected);
    });
  }
});

test.describe('the ten minutes', () => {
  test('[IHM-64] [IHM-04] report each request that a timer makes, and no file of the build', async ({
    page,
  }) => {
    await page.clock.install();
    await serve(
      page,
      TITLE,
      `setInterval(() => fetch('${HEALTH}'), 4 * 60 * 1000);
      setTimeout(() => {
        const script = document.createElement('script');
        script.src = '${BUILD_FILES}chunks/linked-screen.js';
        document.head.append(script);
      }, 60 * 1000);`,
    );
    await page.goto(HELP.address);

    expect(await askedInTenMinutes(page)).toStrictEqual([HEALTH, HEALTH, PING]);
  });
});

test.describe('the visit', () => {
  test('takes a header that holds its title alone for a placeholder, and names it in the report', async ({
    page,
    instance,
  }, testInfo) => {
    await serve(page, TITLE);

    expect(await visit(page, instance.seed, HELP)).toStrictEqual({
      address: '/help',
      kind: 'placeholder',
    });
    expect(testInfo.annotations).toStrictEqual([{ type: 'placeholder', description: '/help' }]);
  });

  test('takes a header with a block after it for a built screen', async ({
    page,
    instance,
  }, testInfo) => {
    await serve(page, `${TITLE}<p>Install the app</p>`);

    expect(await visit(page, instance.seed, HELP)).toStrictEqual({
      address: '/help',
      kind: 'built',
    });
    expect(testInfo.annotations).toStrictEqual([]);
  });

  test('takes a screen whose block arrives half a second late for a built one', async ({
    page,
    instance,
  }) => {
    await serve(
      page,
      TITLE,
      "setTimeout(() => document.querySelector('main').append(document.createElement('hr')), 500);",
    );

    expect(await visit(page, instance.seed, HELP)).toStrictEqual({
      address: '/help',
      kind: 'built',
    });
    await expect(page.getByRole('separator')).toBeVisible();
  });

  // What holds the place of a block: a sentence, or the mark that React leaves without one.
  for (const pending of ['<p>Loading the screen</p>', '<template></template>']) {
    test(`takes a screen whose ${pending} leaves its title alone for a placeholder`, async ({
      page,
      instance,
    }) => {
      await serve(
        page,
        `${TITLE}${pending}`,
        "setTimeout(() => document.querySelector('main').lastElementChild.remove(), 1000);",
      );

      expect(await visit(page, instance.seed, HELP)).toStrictEqual({
        address: '/help',
        kind: 'placeholder',
      });
    });
  }

  for (const title of ['This item no longer exists', 'Something went wrong']) {
    test(`fails on a screen that shows "${title}"`, async ({ page, instance }) => {
      await serve(page, `<header><h1>${title}</h1><a href="/">Go to Home</a></header>`);

      await expect(visit(page, instance.seed, HELP)).rejects.toThrow(title);
    });
  }
});
