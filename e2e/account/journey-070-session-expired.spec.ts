// The journey of a research result that waits, pasted and not saved, while the session expires:
// the app opened again leads to the login page, then back to the import screen with the text,
// which a second device finds too (CA-IHM-07). It runs in the account project because it changes
// a setting of the whole installation, the idle session duration, and moves its clock. It puts
// the setting back to its default whatever step fails, and leaves the clock moved forward.
//
// The server stands in 2030 and dates a draft with the earlier of its clock and the device's, so
// each device here takes the server's instant: a text typed at the real date would be years old
// for the server, past the 7 days of a draft, and the second device would find nothing.
import { z } from 'zod';

import { pastedResult } from '../fixtures/pasted-result';
import { expect, test } from '../fixtures/test';
import { ACCOUNT_PASSWORD, logInAsOwner } from './account-state';

import type { APIRequestContext, Locator, Page } from '@playwright/test';

// Two devices on pages that the accessibility watch checks at each step, the long parameters
// screen among them: three times Playwright's thirty seconds.
const TWO_DEVICES_JOURNEY_MS = 90_000;
const IDLE_DURATION = 'Idle session duration';
const ONE_DAY = '1';
// Past the one day of the session, and far within the 7 days of a draft.
const ABSENCE_MS = 25 * 3_600_000;
// What the clock control answers: the instant that the server now reads.
const CLOCK_ANSWER = z.object({ now: z.iso.datetime() });

const pasteArea = (page: Page) => page.getByRole('textbox', { name: 'Pasted text' });

/** Moves the server's clock forward by `advanceMs`, and gives the instant that it then reads. */
async function serverInstant(request: APIRequestContext, advanceMs: number): Promise<string> {
  const answer = await request.post('/api/test/clock', { data: { advanceMs } });
  expect(answer.status(), 'The clock control refused the command').toBe(200);
  return CLOCK_ANSWER.parse(await answer.json()).now;
}

/**
 * Gives the device of `page` the server's instant, before its first page. Playwright's clock
 * also replaces `performance` by one that knows no navigation, while the app reads the entry of
 * its navigation to tell that it opens (CL-IHM-06): the device keeps the browser's own entries.
 */
async function takeServerInstant(page: Page, request: APIRequestContext): Promise<void> {
  const context = page.context();
  await context.addInitScript(() => {
    Object.assign(globalThis, { browserPerformance: performance });
  });
  await page.clock.install({ time: await serverInstant(request, 0) });
  await context.addInitScript(() => {
    const browserPerformance: unknown = Reflect.get(globalThis, 'browserPerformance');
    if (browserPerformance instanceof Performance) {
      performance.getEntriesByType = (type) => browserPerformance.getEntriesByType(type);
    }
  });
}

/** Has the device of `page`, on Home, keep a copy of it, as an installed app does. */
async function keepHome(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  // The refresh that Home makes as it opens (IHM-04) may interrupt this opening, so the test
  // opens Home again until one holds.
  await expect(async () => {
    await page.goto('/');
  }).toPass();
  const keptPaths = async () =>
    page.evaluate(async () => {
      const copies = await globalThis.caches.open('egoscope-screens');
      const requests = await copies.keys();
      return requests.map((request) => new URL(request.url).pathname);
    });
  await expect.poll(keptPaths).toContain('/');
}

/** The draft of the request `requestId` that the device of `page` keeps: its text, and whether the server holds it. */
async function deviceDraft(page: Page, requestId: number): Promise<unknown> {
  return page.evaluate(
    async (key) => {
      const opening = globalThis.indexedDB.open('egoscope-drafts');
      const database = await new Promise<IDBDatabase>((resolve) => {
        opening.addEventListener('success', () => {
          resolve(opening.result);
        });
      });
      const reading = database.transaction('copies').objectStore('copies').get(key);
      const copy = await new Promise<unknown>((resolve) => {
        reading.addEventListener('success', () => {
          resolve(reading.result);
        });
      });
      database.close();
      return copy;
    },
    `research_result:${String(requestId)}`,
  );
}

/** Opens the parameters screen, and gives its item of the idle session duration. */
async function openIdleDuration(page: Page): Promise<Locator> {
  await page.goto('/settings/parameters');
  const heading = page.getByRole('heading', { level: 3, name: IDLE_DURATION, exact: true });
  return page.getByRole('listitem').filter({ has: heading });
}

test.describe('a session that expires while a pasted result waits', () => {
  // On a device of its own: the session of the page may have expired, and its clock is moved.
  test.afterEach(async ({ browser, accessibility }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await accessibility.watch(page);
    await logInAsOwner(page);
    const duration = await openIdleDuration(page);
    const restore = duration.getByRole('button', { name: 'Restore default' });
    if (await restore.isEnabled()) {
      await restore.click();
      await expect(
        duration.getByText('Default restored: it applies from its next use.'),
      ).toBeVisible();
    }
    await context.close();
  });

  test('[CA-IHM-07] [IHM-11] [IHM-41] [IHM-42] leads the owner back to the import screen with the whole pasted text once they log in again, and shows that text on a second device', async ({
    page,
    request: control,
    browser,
    accessibility,
    instance,
  }) => {
    test.setTimeout(TWO_DEVICES_JOURNEY_MS);
    const seeded = await instance.seed('own-request-to-do');
    const { request } = seeded;
    const text = pastedResult(seeded);
    const requestPath = `/backtests/${String(request.id)}`;
    const importPath = `${requestPath}/import`;
    await takeServerInstant(page, control);
    await logInAsOwner(page);
    await keepHome(page);

    const duration = await openIdleDuration(page);
    await duration.getByRole('textbox', { name: IDLE_DURATION, exact: true }).fill(ONE_DAY);
    await duration.getByRole('button', { name: 'Save the value' }).click();
    await expect(duration.getByText('Value saved: it applies from its next use.')).toBeVisible();

    // This use of the session gives it one day.
    await page.goto(importPath);
    await pasteArea(page).fill(text);
    await expect(page.getByText(/^Draft saved at /u)).toBeVisible();
    // Those words tell of the copy of the device alone; the server's is still on its way.
    await expect
      .poll(async () => deviceDraft(page, request.id))
      .toMatchObject({ text, sent: true });

    await serverInstant(control, ABSENCE_MS);
    await page.clock.fastForward(ABSENCE_MS);
    await page.goto('/');

    await expect(page).toHaveURL(`/log-in?next=${encodeURIComponent(importPath)}&ended=expired`);
    await expect(page.getByRole('status').filter({ hasText: 'Session expired' })).toBeVisible();
    // The expiry erases nothing: the text below is not only the one that the server gives back.
    expect(await deviceDraft(page, request.id)).toMatchObject({ text });
    await page.getByLabel('Password').fill(ACCOUNT_PASSWORD);
    await page.getByLabel('Password').press('Enter');

    await expect(page).toHaveURL(importPath);
    await expect(page.getByRole('link', { name: request.reference })).toBeVisible();
    await expect(pasteArea(page)).toHaveValue(text);

    // A device that never held the text takes it from the server.
    const another = await browser.newContext();
    const secondDevice = await another.newPage();
    await accessibility.watch(secondDevice);
    await takeServerInstant(secondDevice, control);
    await logInAsOwner(secondDevice);
    await secondDevice.goto(requestPath);
    await secondDevice.getByRole('link', { name: 'Paste result' }).click();
    await expect(secondDevice).toHaveURL(importPath);
    await expect(pasteArea(secondDevice)).toHaveValue(text);
    await another.close();
  });
});
