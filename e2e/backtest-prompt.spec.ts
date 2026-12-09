import { expect, test } from './fixtures/test';

import type { Page } from '@playwright/test';

// The last copy of the prompt, its date and time in the owner's zone: "prompt copied on
// Thu 26 Nov 2026 at 14:03".
const LAST_COPY = /^prompt copied on \w{3} \d{1,2} \w{3} \d{4} at \d{2}:\d{2}$/u;
const OFFLINE_CONFIRMATION = 'Prompt copied. Offline: the time of this copy is not recorded.';
// The paths of the screens that the server action of a copy posts to, which a copy offline
// or a canceled share never reaches.
const POST = 'POST';
const HOME = '/';

test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

/** The path of the request page of `requestId`. */
const requestPath = (requestId: number): string => `/backtests/${String(requestId)}`;

/** What the clipboard of `page` holds. */
async function clipboardOf(page: Page): Promise<string> {
  return page.evaluate(async () => navigator.clipboard.readText());
}

/** The requests that `page` sends to the server as posts, a Server Action's among them, kept as it goes. */
function postsSentBy(page: Page): readonly string[] {
  const sent: string[] = [];
  page.on('request', (request) => {
    if (request.method() === POST) {
      sent.push(request.url());
    }
  });
  return sent;
}

/**
 * Gives `page` a share sheet that ends as `outcome` says, and keeps the texts it received,
 * which `sharedWith` reads.
 */
async function installShareSheet(page: Page, outcome: 'shared' | 'closed'): Promise<void> {
  await page.addInitScript((sheetOutcome) => {
    const received: string[] = [];
    Object.defineProperty(globalThis, 'sharedTexts', { value: received, configurable: true });
    Object.defineProperty(navigator, 'share', {
      configurable: true,
      value: async (data: ShareData) => {
        received.push(data.text ?? '');
        await Promise.resolve();
        if (sheetOutcome === 'closed') {
          throw new DOMException('Closed', 'AbortError');
        }
      },
    });
  }, outcome);
}

/** The texts that the share sheet of `page` received. */
async function sharedWith(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const texts: unknown = Reflect.get(globalThis, 'sharedTexts');
    return Array.isArray(texts) ? texts.map(String) : [];
  });
}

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

test.describe('the prompt of a request', () => {
  test('[IHM-39] [BKT-20] [IHM-27] copies the whole prompt in one tap, confirms it and shows when it was copied, which the screen keeps', async ({
    page,
    instance,
  }) => {
    const { request } = await instance.seed('own-request-to-do');

    await page.goto(requestPath(request.id));
    const prompt = page.getByRole('region', { name: 'Prompt' });
    await expect(prompt).toHaveText(request.promptText);
    await page.getByRole('button', { name: 'Show all' }).click();
    await expect(page.getByRole('button', { name: 'Show less' })).toBeVisible();
    await expect(page.getByText(LAST_COPY)).toBeHidden();
    await page.getByRole('button', { name: 'Copy prompt' }).click();

    await expect(page.getByRole('status').filter({ hasText: 'Prompt copied' })).toBeVisible();
    expect(await clipboardOf(page)).toBe(request.promptText);
    await expect(page.getByText(LAST_COPY)).toBeVisible();
    await page.reload();
    await expect(page.getByText(LAST_COPY)).toBeVisible();
    await expect(page.getByText('The copied text is no longer up to date')).toBeHidden();
    await expect(page.getByRole('link', { name: 'Open research tool' })).toBeHidden();
  });

  test('[BKT-20] [CL-BKT-12] records a completed share as a copy', async ({ page, instance }) => {
    await installShareSheet(page, 'shared');
    const { request } = await instance.seed('own-request-to-do');

    await page.goto(requestPath(request.id));
    await page.getByRole('button', { name: 'Share' }).click();

    await expect(page.getByText(LAST_COPY)).toBeVisible();
    await expect.poll(async () => sharedWith(page)).toStrictEqual([request.promptText]);
  });

  test('[BKT-20] [CL-BKT-12] records nothing when the owner closes the share sheet', async ({
    page,
    instance,
  }) => {
    await installShareSheet(page, 'closed');
    const { request } = await instance.seed('own-request-to-do');

    await page.goto(requestPath(request.id));
    const posts = postsSentBy(page);
    await page.getByRole('button', { name: 'Share' }).click();

    await expect.poll(async () => sharedWith(page)).toStrictEqual([request.promptText]);
    await page.reload();
    await expect(page.getByRole('region', { name: 'Prompt' })).toBeVisible();
    expect(posts).toStrictEqual([]);
    await expect(page.getByText(LAST_COPY)).toBeHidden();
  });

  test('[CL-IHM-14] [IHM-57] offline, copies the kept prompt, says that the time of the copy is not recorded and sends nothing later', async ({
    page,
    instance,
  }) => {
    const { request } = await instance.seed('own-request-to-do');
    const path = requestPath(request.id);
    await page.goto(HOME);
    await appWorkerReady(page);
    await page.goto(path);
    await expect(page.getByRole('region', { name: 'Prompt' })).toBeVisible();
    await expect.poll(async () => keptCopies(page)).toContain(path);

    await page.context().setOffline(true);
    await page.goto(path);
    const posts = postsSentBy(page);
    await page.getByRole('button', { name: 'Copy prompt' }).click();

    await expect(page.getByText(OFFLINE_CONFIRMATION)).toBeVisible();
    expect(await clipboardOf(page)).toBe(request.promptText);
    await page.context().setOffline(false);
    await page.reload();
    await expect(page.getByRole('region', { name: 'Prompt' })).toBeVisible();
    await expect(page.getByText(LAST_COPY)).toBeHidden();
    expect(posts).toStrictEqual([]);
  });

  test('[CL-IHM-19] says that an address that names no request leads to no item, with the status of a page', async ({
    page,
  }) => {
    const response = await page.goto('/backtests/not-a-request');

    expect(response?.status()).toBe(200);
    await expect(
      page.getByRole('heading', { level: 1, name: 'This item no longer exists' }),
    ).toBeVisible();
  });
});
