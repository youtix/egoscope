// The account settings, which end sessions: the password change and the two logouts.
// journey-order.spec.ts runs it after the access journeys; it logs in with the password they
// leave, puts that password back whatever step fails, and types no wrong password.
import { expect, test } from '../fixtures/test';
import { ACCOUNT_PASSWORD, logInAsOwner } from './account-state';

import type { APIRequestContext, Browser, Page } from '@playwright/test';

// Two devices on every page that the accessibility watch checks: three times Playwright's
// thirty seconds.
const TWO_DEVICES_JOURNEY_MS = 90_000;
const ACCOUNT = '/settings/account';
const LOG_IN_AGAIN = '/log-in?next=%2F';
const SAVE = 'Save the password';
const SAVED = 'Password saved: every other device is logged out.';
const WRONG = 'This password is wrong: type it again.';
// Past the window in which the failed logins are counted, `auth.loginFailureWindowMinutes`, 15
// by default, with one minute to spare (TRV-61).
const PAST_FAILURE_WINDOW_MS = 16 * 60_000;
// A dummy, one character short of the minimum length of 12, which `changePassword` refuses
// before it examines the current password, so that it counts as no failed login (TRV-61).
const TOO_SHORT = 'eleven-char';
const CHANGED_TO = 'changed-in-the-account-settings';
const DRAFT = 'EVENT 1: the Redwater Foxes forward changes agents.';
// What a device keeps for the owner once it erased its data (IHM-08, DSN-33).
const NO_DEVICE_DATA = { copies: [], drafts: 0, local: 0, session: 0 };

/**
 * Keeps on the device of `page` what the app keeps there for the owner: a copy of a screen,
 * a draft that never reached the server, and the last screen in each storage.
 */
async function keepDeviceData(page: Page): Promise<void> {
  await page.evaluate(async (text) => {
    const copies = await globalThis.caches.open('egoscope-screens');
    await copies.put('/players', new Response('<h1>Players</h1>'));
    const opening = globalThis.indexedDB.open('egoscope-drafts', 1);
    opening.addEventListener('upgradeneeded', () => {
      opening.result.createObjectStore('copies', { keyPath: 'key' });
      opening.result.createObjectStore('contact');
    });
    const database = await new Promise<IDBDatabase>((resolve) => {
      opening.addEventListener('success', () => {
        resolve(opening.result);
      });
    });
    const writing = database.transaction('copies', 'readwrite');
    writing.objectStore('copies').put({
      key: 'research_result:1',
      target: { kind: 'research_result', requestId: 1 },
      text,
      updatedAt: 0,
      sent: false,
      withdrawnEventCount: null,
      status: 'kept',
    });
    await new Promise((resolve) => {
      writing.addEventListener('complete', resolve);
    });
    database.close();
    localStorage.setItem('egoscope.last-screen', '{"path":"/players","scrollY":0}');
    sessionStorage.setItem('egoscope.last-screen', '{"path":"/players","scrollY":0}');
  }, DRAFT);
}

/** What the device of `page` keeps for the owner: its copies, drafts and storages. */
async function deviceData(page: Page) {
  return page.evaluate(async () => {
    const copies = await globalThis.caches.open('egoscope-screens');
    const kept = await copies.keys();
    const opening = globalThis.indexedDB.open('egoscope-drafts', 1);
    opening.addEventListener('upgradeneeded', () => {
      opening.result.createObjectStore('copies', { keyPath: 'key' });
      opening.result.createObjectStore('contact');
    });
    const database = await new Promise<IDBDatabase>((resolve) => {
      opening.addEventListener('success', () => {
        resolve(opening.result);
      });
    });
    const counting = database.transaction('copies').objectStore('copies').count();
    const drafts = await new Promise<number>((resolve) => {
      counting.addEventListener('success', () => {
        resolve(counting.result);
      });
    });
    database.close();
    return {
      copies: kept.map((request) => new URL(request.url).pathname),
      drafts,
      local: localStorage.length,
      session: sessionStorage.length,
    };
  });
}

/** Changes the password from the account settings of `page`, which holds a session. */
async function changePassword(page: Page, current: string, chosen: string): Promise<void> {
  await page.goto(ACCOUNT);
  await page.getByLabel('Current password', { exact: true }).fill(current);
  await page.getByLabel('New password', { exact: true }).fill(chosen);
  await page.getByRole('button', { name: SAVE }).click();
}

/**
 * Moves the server's clock forward past the window of the failed logins, so that the one wrong
 * password that `putBack` may have typed counts toward no lockout (TRV-61).
 */
async function forgetFailedLogin(request: APIRequestContext): Promise<void> {
  const answer = await request.post('/api/test/clock', {
    data: { advanceMs: PAST_FAILURE_WINDOW_MS },
  });
  expect(answer.status(), 'The clock control refused the command').toBe(200);
}

/**
 * Puts back on `page` the password that the access journeys chose, once a journey may have
 * changed it to `changed`, whatever step failed: before the change, after it or during it. The
 * account then holds one of the two, and `page` may have lost its session. A login or a change
 * with `changed` that is refused as a wrong password tells that the account still holds the
 * first one, and that refusal is put out of the window of the failed logins.
 */
async function putBack(page: Page, request: APIRequestContext, changed: string): Promise<void> {
  await page.goto(ACCOUNT);
  const account = page.getByRole('heading', { level: 1, name: 'Account' });
  const logIn = page.getByLabel('Password', { exact: true });
  const wrong = page.getByText(WRONG).first();
  await expect(account.or(logIn)).toBeVisible();
  if (await logIn.isVisible()) {
    await logIn.fill(changed);
    await logIn.press('Enter');
    await expect(account.or(wrong)).toBeVisible();
    if (await wrong.isVisible()) {
      await forgetFailedLogin(request);
      return;
    }
  }
  await changePassword(page, changed, ACCOUNT_PASSWORD);
  await expect(page.getByText(SAVED).or(wrong)).toBeVisible();
  if (await wrong.isVisible()) {
    await forgetFailedLogin(request);
  }
}

/** A second device, watched by the accessibility watch, logged in as the owner on Home. */
async function secondDevice(
  browser: Browser,
  baseURL: string | undefined,
  watch: (page: Page) => Promise<void>,
): Promise<Page> {
  const context = await browser.newContext(baseURL === undefined ? {} : { baseURL });
  const device = await context.newPage();
  await watch(device);
  await logInAsOwner(device);
  return device;
}

/** Declares the journeys of the account settings, in journey-order.spec.ts. */
export function settingsAccount(): void {
  test.describe('the account settings', () => {
    // The password that the account may hold once a journey has asked for a change, to be put
    // back: set before the change is asked for, since a step that fails after it may leave it.
    let changedTo: string | null = null;

    test.beforeEach(async ({ page }) => {
      await logInAsOwner(page);
    });

    test.afterEach(async ({ page, request }) => {
      if (changedTo === null) {
        return;
      }
      const changed = changedTo;
      changedTo = null;
      await putBack(page, request, changed);
    });

    test('[IHM-09] [TRV-60] [CL-TRV-15] changes the password with the current one, after a refusal of one too short, and sends the other device to the login page while this one stays logged in', async ({
      page,
      browser,
      baseURL,
      accessibility,
    }) => {
      test.setTimeout(TWO_DEVICES_JOURNEY_MS);
      const other = await secondDevice(browser, baseURL, async (device) =>
        accessibility.watch(device),
      );

      await changePassword(page, ACCOUNT_PASSWORD, TOO_SHORT);
      await expect(page.getByRole('alert', { name: 'Your password was not saved' })).toContainText(
        'This password is too short: use at least 12 characters.',
      );
      // The refusal, checked by the watch in the light theme above, then in the dark one.
      await page.emulateMedia({ colorScheme: 'dark' });
      await expect(page.getByLabel('New password', { exact: true })).toHaveAccessibleDescription(
        'Use at least 12 characters. Saving a new password logs out every other device. This password is too short: use at least 12 characters.',
      );
      changedTo = CHANGED_TO;
      await changePassword(page, ACCOUNT_PASSWORD, CHANGED_TO);
      await expect(page.getByText(SAVED)).toBeVisible();

      await page.reload();
      await expect(page.getByRole('heading', { level: 1, name: 'Account' })).toBeVisible();
      await other.reload();
      await expect(other).toHaveURL(`${LOG_IN_AGAIN}&ended=password_changed`);
      await expect(other.getByRole('status').filter({ hasText: 'Password changed' })).toBeVisible();
      await other.context().close();
    });

    test('[IHM-08] [DSN-33] [CL-IHM-06] [CL-IHM-10] warns before a logout that an unsent draft would be erased, then erases the device data and opens the login page, then Home', async ({
      page,
    }) => {
      await page.goto(ACCOUNT);
      await keepDeviceData(page);
      await page.reload();
      const logOut = page.getByRole('button', { name: 'Log out', exact: true });
      await expect(logOut).toHaveAttribute('aria-haspopup', 'dialog');

      await logOut.click();
      const warning = page.getByRole('alertdialog', { name: 'Log out of this device?' });
      await expect(warning).toContainText(
        'Drafts already on the server stay retrievable from their request.',
      );
      // The warning, checked by the watch in the light theme above, then in the dark one.
      await page.emulateMedia({ colorScheme: 'dark' });
      await expect(warning).toBeVisible();
      await warning.getByRole('button', { name: 'Erase the draft and log out' }).click();

      await expect(page).toHaveURL(LOG_IN_AGAIN);
      await expect.poll(async () => deviceData(page)).toStrictEqual(NO_DEVICE_DATA);
      await page.goto(ACCOUNT);
      await expect(page).toHaveURL('/log-in?next=%2Fsettings%2Faccount');
      await logInAsOwner(page);
      await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible();
    });

    test('[IHM-08] [TRV-62] [CL-IHM-10] logs out of all devices, after which the other device erases its data at its next request, before the login page shows', async ({
      page,
      browser,
      baseURL,
      accessibility,
    }) => {
      test.setTimeout(TWO_DEVICES_JOURNEY_MS);
      const other = await secondDevice(browser, baseURL, async (device) =>
        accessibility.watch(device),
      );
      await keepDeviceData(other);

      await page.goto(ACCOUNT);
      await page.getByRole('button', { name: 'Log out of all devices' }).click();

      await expect(page).toHaveURL(LOG_IN_AGAIN);
      await expect.poll(async () => deviceData(page)).toStrictEqual(NO_DEVICE_DATA);
      await other.reload();
      await expect(other).toHaveURL(`${LOG_IN_AGAIN}&ended=logged_out`);
      await expect(other.getByRole('status').filter({ hasText: 'Logged out' })).toBeVisible();
      await expect.poll(async () => deviceData(other)).toStrictEqual(NO_DEVICE_DATA);
      await other.context().close();
    });
  });
}
