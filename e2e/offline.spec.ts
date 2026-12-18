import { expect, test } from './fixtures/test';

import type { Page } from '@playwright/test';

// The screen that the app opens on, for the signed-in owner of every test's browser context.
const HOME = '/';
// A main screen, which stays readable offline (module map section 3.3, "cached").
const PLAYERS = '/players';
// A screen that needs the network (module map section 3.3, "—").
const SETTINGS = '/settings';
// The banner over a copy, its date and time in the owner's zone: "Offline — data from Thu
// 26 Nov 2026 at 14:03".
const OFFLINE_COPY = /^Offline — data from \w{3} \d{1,2} \w{3} \d{4} at \d{2}:\d{2}$/u;
const NOT_KEPT_MESSAGE =
  'This screen is not available offline: connect to the internet to open it.';
// The session cookie, which the signed-in owner of every test's browser context holds.
const SESSION_COOKIE = '__Host-egoscope-session';
// A screen whose object no longer exists: a type that the app never knew.
const GONE = '/types/withdrawn-type';
// The link of the offline page, its way out.
const GO_TO_HOME = 'Go to Home';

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

/** The heading of the settings screen, which needs the network. */
const settingsHeading = (page: Page) => page.getByRole('heading', { level: 1, name: 'Settings' });

/** The heading of the players screen, which a copy of it shows too. */
const playersHeading = (page: Page) => page.getByRole('heading', { level: 1, name: 'Players' });

/** Opens the players screen with the worker in control, and waits until the device keeps it. */
async function keepPlayers(page: Page): Promise<void> {
  await page.goto(HOME);
  await appWorkerReady(page);
  await page.goto(PLAYERS);
  await expect(playersHeading(page)).toBeVisible();
  await expect.poll(async () => keptCopies(page)).toContain(PLAYERS);
}

/** The paths that `page` shows, each move of the router included, kept as it goes. */
function pathsShown(page: Page): readonly string[] {
  const shown: string[] = [];
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) {
      shown.push(new URL(frame.url()).pathname);
    }
  });
  return shown;
}

test.describe('the app offline', () => {
  test('[IHM-57] [CA-TRV-38] [TRV-22] keeps a main screen readable offline under the banner that dates its copy, and drops the banner once the network returns', async ({
    page,
  }) => {
    await page.goto(HOME);
    await appWorkerReady(page);
    await page.goto(PLAYERS);
    await expect(page.getByRole('heading', { level: 1, name: 'Players' })).toBeVisible();
    await expect.poll(async () => keptCopies(page)).toContain(PLAYERS);

    await page.context().setOffline(true);
    await page.goto(PLAYERS);

    await expect(page.getByRole('heading', { level: 1, name: 'Players' })).toBeVisible();
    await expect(page.getByRole('status').filter({ hasText: /^Offline/u })).toHaveText(
      OFFLINE_COPY,
    );

    await page.context().setOffline(false);

    await expect(page.getByText(OFFLINE_COPY)).toBeHidden();
    await expect(page.getByRole('heading', { level: 1, name: 'Players' })).toBeVisible();
  });

  test('[IHM-57] [TRV-22] says offline that a screen that needs the network is not available offline, even after a visit', async ({
    page,
  }) => {
    await page.goto(HOME);
    await appWorkerReady(page);
    await page.goto(SETTINGS);
    await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible();

    await page.context().setOffline(true);
    await page.goto(SETTINGS);

    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Offline');
    await expect(page.getByText(NOT_KEPT_MESSAGE)).toBeVisible();
    await expect(page).toHaveURL(SETTINGS);
  });

  test('[IHM-41] [CA-IHM-06] [CL-IHM-06] reopened at its address, the app shows the last screen that the owner left', async ({
    page,
  }) => {
    await page.goto('/more');
    await expect(page.getByRole('heading', { level: 1, name: 'More' })).toBeVisible();

    await page.goto(HOME);

    await expect(page).toHaveURL('/more');
    await expect(page.getByRole('heading', { level: 1, name: 'More' })).toBeVisible();
  });

  test('[IHM-57] [CA-TRV-38] keeps readable offline a main screen that the owner opened by the navigation bar', async ({
    page,
  }) => {
    await page.goto(HOME);
    await appWorkerReady(page);

    await page.getByRole('navigation').getByRole('link', { name: 'Players', exact: true }).click();
    await expect(page).toHaveURL(PLAYERS);
    await expect(playersHeading(page)).toBeVisible();
    await expect.poll(async () => keptCopies(page)).toContain(PLAYERS);

    await page.context().setOffline(true);
    await page.goto(PLAYERS);

    await expect(playersHeading(page)).toBeVisible();
    await expect(page.getByRole('status').filter({ hasText: /^Offline/u })).toHaveText(
      OFFLINE_COPY,
    );
  });

  test('[IHM-57] [CL-DSN-18] [IHM-11] keeps the copy of a main screen whole when the server refuses an expired session, and shows it offline', async ({
    page,
  }) => {
    await keepPlayers(page);
    // An expired session: a token that the server no longer knows, from the same login.
    // The cookie keeps every attribute of the session's own, its domain and path among them.
    const cookies = await page.context().cookies();
    const forgotten = cookies
      .filter(({ name }) => name === SESSION_COOKIE)
      .map((cookie) => ({
        ...cookie,
        value: `forgotten-token.${cookie.value.split('.', 2)[1] ?? ''}`,
      }));
    expect(forgotten).toHaveLength(1);

    // The device's own reads that left before the token was forgotten, a reload of its
    // copies or its contact with the server, may still bring back the open session's
    // cookie, which every read renews: the token is forgotten again until the server
    // refuses the session.
    await expect(async () => {
      await page.context().clearCookies({ name: SESSION_COOKIE });
      await page.context().addCookies(forgotten);
      await page.goto(PLAYERS);
      await expect(page).toHaveURL(/\/log-in\?/u);
    }).toPass();
    await page.context().setOffline(true);
    await page.goto(PLAYERS);

    await expect(playersHeading(page)).toBeVisible();
    await expect(page.getByRole('status').filter({ hasText: /^Offline/u })).toHaveText(
      OFFLINE_COPY,
    );
  });

  test('[IHM-57] [IHM-04] dates the copy of a main screen when the server does not answer, though the device counts as online', async ({
    page,
  }) => {
    await keepPlayers(page);
    await page.context().route(
      (url) => [PLAYERS, '/api/health'].includes(url.pathname),
      async (route) => route.abort(),
    );

    await page.goto(PLAYERS);

    await expect(playersHeading(page)).toBeVisible();
    await expect(page.getByRole('status').filter({ hasText: /^Offline/u })).toHaveText(
      OFFLINE_COPY,
    );
    expect(await page.evaluate(() => navigator.onLine)).toBe(true);
  });

  test('[CL-IHM-06] [IHM-41] reopened at its address, opens Home when the object of the last screen no longer exists', async ({
    page,
  }) => {
    await page.goto(GONE);
    await expect(
      page.getByRole('heading', { level: 1, name: 'This item no longer exists' }),
    ).toBeVisible();
    const shown = pathsShown(page);

    await page.goto(HOME);

    await expect.poll(() => shown).toContain(GONE);
    await expect(page).toHaveURL(HOME);
    await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible();
  });

  test('[TRV-22] [IHM-41] [IHM-57] [CL-IHM-06] offline, leads from the page of the last screen that the app could not bring back to Home, which stays', async ({
    page,
  }) => {
    await page.goto(SETTINGS);
    await expect(settingsHeading(page)).toBeVisible();
    await appWorkerReady(page);
    // Opened with the worker in control, Home is kept on the device, then brings back the
    // screen that the owner left.
    await page.goto(HOME);
    await expect(page).toHaveURL(SETTINGS);
    await expect(settingsHeading(page)).toBeVisible();
    await expect.poll(async () => keptCopies(page)).toContain(HOME);
    // Settings again, as a document of its own: Home refreshes as it opens once the server
    // has answered (IHM-04), a refresh that may still be on its way, and one that the cut
    // network fails turns into a browser navigation, which would interrupt the opening of
    // Home below. The opening of Settings refreshes nothing, and its departure keeps it as
    // the last screen.
    await page.goto(SETTINGS);
    await expect(settingsHeading(page)).toBeVisible();

    await page.context().setOffline(true);
    // Home shows its copy, then brings back Settings by a browser navigation, which the
    // network cannot answer: the test waits for the page it ends on, not for Home's load.
    await page.goto(HOME, { waitUntil: 'commit' });

    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Offline');
    await expect(page.getByText(NOT_KEPT_MESSAGE)).toBeVisible();
    await expect(page).toHaveURL(SETTINGS);

    await page.getByRole('link', { name: GO_TO_HOME }).click();

    // The banner over a copy, which only the app shows once it runs.
    await expect(page.getByRole('status').filter({ hasText: /^Offline/u })).toHaveText(
      OFFLINE_COPY,
    );
    await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible();
    await expect(page).toHaveURL(HOME);
  });
});
