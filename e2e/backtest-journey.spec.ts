// The backtest round trip where it is interrupted: the device goes offline on the request and
// on the import screen (CA-IHM-14), or the tab closes during the preview (CA-IMP-22). The round
// trip that ends in a save is e2e/account/journey-070-backtest-banner.spec.ts. Neither test
// here saves an import, and neither declines an event, which would make every device of this
// shared server drop its unsent drafts (CL-DSN-22).
import { pastedResult } from './fixtures/pasted-result';
import { expect, test } from './fixtures/test';

import type { Browser, Page } from '@playwright/test';

// An import up to its long preview, then the same screen again, offline or on another device,
// each step checked by the accessibility watch: twice Playwright's thirty seconds.
const WHOLE_IMPORT_MS = 60_000;
const PARTIAL_IMPORT = /^1 refused event will be missing from the backtest/u;
const UNAVAILABLE_OFFLINE = 'Unavailable offline: connect to the internet to do this.';
// What the session control answers once the session is open.
const SESSION_OPENED = 204;

test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

const requestPath = (requestId: number): string => `/backtests/${String(requestId)}`;
const importPath = (requestId: number): string => `${requestPath(requestId)}/import`;

const pasteArea = (page: Page) => page.getByRole('textbox', { name: 'Pasted text' });
const preview = (page: Page) => page.getByRole('region', { name: 'Result of the check' });
const checkButton = (page: Page) => page.getByRole('button', { name: 'Check', exact: true });
const offlineBanner = (page: Page) => page.getByRole('status').filter({ hasText: /^Offline/u });

/** The status "To do" of the request, as its page and the head of the import screen write it. */
const toDo = (page: Page) =>
  page
    .getByRole('main')
    .getByRole('definition')
    .filter({ hasText: /^To do$/u });

/** Follows "Paste result" from the page of the request, pastes `text` and checks it. */
async function pasteAndCheck(page: Page, requestId: number, text: string): Promise<void> {
  await page.getByRole('link', { name: 'Paste result' }).click();
  await expect(page).toHaveURL(importPath(requestId));
  await pasteArea(page).fill(text);
  await expect(page.getByText(/^Draft saved at /u)).toBeVisible();
  await checkButton(page).click();
  await expect(preview(page).getByRole('heading', { name: 'Preview' })).toBeVisible();
}

/** Opens the app, then the page of the request, and waits until the device keeps its copy. */
async function openKeptRequest(page: Page, path: string): Promise<void> {
  await page.goto('/');
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await page.goto(path);
  await expect(page.getByRole('region', { name: 'Prompt' })).toBeVisible();
  const keptPaths = async () =>
    page.evaluate(async () => {
      const copies = await globalThis.caches.open('egoscope-screens');
      const requests = await copies.keys();
      return requests.map((request) => new URL(request.url).pathname);
    });
  await expect.poll(keptPaths).toContain(path);
}

/**
 * Whether the draft of the request has reached the server, as the device records it: "Draft
 * saved at" tells only that the device keeps it. The app has made the store by then.
 */
async function isDraftSent(page: Page, requestId: number): Promise<boolean> {
  return page.evaluate(
    async (key) => {
      const opening = globalThis.indexedDB.open('egoscope-drafts', 1);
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
      return typeof copy === 'object' && copy !== null && 'sent' in copy && copy.sent === true;
    },
    `research_result:${String(requestId)}`,
  );
}

/** The page of a second device, with a session of its own and nothing kept. */
async function secondDevice(browser: Browser, watch: (page: Page) => Promise<void>): Promise<Page> {
  const context = await browser.newContext();
  const answer = await context.request.post('/api/test/session');
  expect(answer.status(), 'The session control opened no session').toBe(SESSION_OPENED);
  const device = await context.newPage();
  await watch(device);
  return device;
}

test.describe('an interrupted backtest round trip', () => {
  test('[CA-IHM-14] [IHM-57] [IHM-58] offline, shows and copies the prompt of a request already loaded, then holds "Check" and "Save" back with their reason and keeps the pasted text', async ({
    page,
    instance,
  }) => {
    test.setTimeout(WHOLE_IMPORT_MS);
    const seeded = await instance.seed('own-request-to-do');
    const { request } = seeded;
    const text = pastedResult(seeded);
    await openKeptRequest(page, requestPath(request.id));

    await page.context().setOffline(true);
    await page.goto(requestPath(request.id));
    await expect(offlineBanner(page)).toBeVisible();
    await expect(page.getByRole('region', { name: 'Prompt' })).toHaveText(request.promptText);
    await page.getByRole('button', { name: 'Copy prompt' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Prompt copied' })).toBeVisible();
    expect(await page.evaluate(async () => navigator.clipboard.readText())).toBe(
      request.promptText,
    );
    await page.context().setOffline(false);
    await expect(offlineBanner(page)).toBeHidden();

    await pasteAndCheck(page, request.id, text);
    const save = page.getByRole('button', { name: 'Save accepted events' });
    await page.getByRole('checkbox', { name: PARTIAL_IMPORT }).check();
    await expect(save).toBeEnabled();

    await page.context().setOffline(true);
    for (const button of [checkButton(page), save]) {
      await expect(button).toBeDisabled();
      await expect(button).toHaveAccessibleDescription(UNAVAILABLE_OFFLINE);
    }
    await expect(pasteArea(page)).toHaveValue(text);

    await page.context().setOffline(false);
    await expect(save).toBeEnabled();
    await page.reload();
    await expect(pasteArea(page)).toHaveValue(text);
  });

  test('[CA-IMP-22] [IMP-01] [IMP-03] saves nothing when the tab closes during the preview, and keeps the pasted text as a draft alone, on this device and on another', async ({
    page,
    browser,
    accessibility,
    instance,
  }) => {
    test.setTimeout(WHOLE_IMPORT_MS);
    const seeded = await instance.seed('own-request-to-do');
    const { request, player } = seeded;
    const text = pastedResult(seeded);
    const device = page.context();
    await page.goto(requestPath(request.id));
    await pasteAndCheck(page, request.id, text);
    await expect(
      page.getByRole('main').getByRole('link', { name: request.reference }),
    ).toBeVisible();

    await page.close();
    const reopened = await device.newPage();
    await accessibility.watch(reopened);
    await reopened.goto(importPath(request.id));

    await expect(pasteArea(reopened)).toHaveValue(text);
    await expect(preview(reopened)).toHaveCount(0);
    await expect(toDo(reopened)).toBeVisible();

    await expect.poll(async () => isDraftSent(reopened, request.id)).toBe(true);
    const other = await secondDevice(browser, async (opened) => accessibility.watch(opened));
    await other.goto(importPath(request.id));
    await expect(pasteArea(other)).toHaveValue(text);
    await expect(preview(other)).toHaveCount(0);

    await other.goto(requestPath(request.id));
    await expect(toDo(other)).toBeVisible();
    await other.goto(`/players/${player.id}`);
    await expect(
      other
        .getByRole('region', { name: 'Backtest', exact: true })
        .getByRole('heading', { name: 'No backtest yet' }),
    ).toBeVisible();
    await other.context().close();
  });
});
