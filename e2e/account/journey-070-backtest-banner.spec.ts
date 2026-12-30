// The whole backtest round trip, from "Copy prompt" to the player page through the banner of
// Home (IMP-01, IHM-39, IHM-40). It runs in the account project because the banner is that of the
// whole installation: it names the request to do copied last, whoever copied it, and "Later"
// hides it on every device. So the journey first copies two requests of its own, past any
// "Later" that another journey left: once the third one, copied by hand, is imported, the
// banner names the second one, and no request of another journey.
//
// The account server stands in 2030 while the browser is at the real date, so nothing here
// reads the age of a copy. The journey types no wrong password, changes no setting, declines
// no event, and moves the server's clock only forward.
import { pastedResult } from '../fixtures/pasted-result';
import { expect, test } from '../fixtures/test';
import { logInAsOwner } from './account-state';

import type { InstanceAnswer } from '../fixtures/instances';
import type { APIRequestContext, Page } from '@playwright/test';

type RequestToDo = InstanceAnswer<'own-request-to-do'>;

// A whole import and a second device, on pages that the accessibility watch checks at each
// step: three times Playwright's thirty seconds.
const ROUND_TRIP_MS = 90_000;
// Between two copies, so that the later one is the latest: a fixed clock gives every copy of
// one minute the same instant.
const BETWEEN_COPIES_MS = 60_000;
const COPY_RECORDED = /^prompt copied on /u;
const PARTIAL_IMPORT = /^1 refused event will be missing from the backtest/u;
const COVERED = 'From Tue 24 Oct 2023 to Sun 8 Nov 2026, sheet version 1';

/** The banner of Home, whose text starts with "Backtest in progress". */
const bannerOf = (page: Page) =>
  page.getByRole('status').filter({ hasText: /^Backtest in progress/u });

/** Moves the server's clock forward, past the copies and the "Later" made until now. */
async function moveClockOn(server: APIRequestContext): Promise<void> {
  const answer = await server.post('/api/test/clock', { data: { advanceMs: BETWEEN_COPIES_MS } });
  expect(answer.status(), 'The clock control refused the command').toBe(200);
}

/** Goes to Home by the navigation, whose link also carries the count of the things to do. */
async function goHome(page: Page): Promise<void> {
  await page
    .getByRole('navigation')
    .getByRole('link', { name: /^Home\b/u })
    .click();
  await expect(page).toHaveURL('/');
}

/** Copies the prompt of the request on its page, and waits until the server has recorded it. */
async function copyPrompt(page: Page, { request }: RequestToDo): Promise<void> {
  await page.goto(`/backtests/${String(request.id)}`);
  await page.getByRole('button', { name: 'Copy prompt' }).click();

  await expect(page.getByRole('status').filter({ hasText: 'Prompt copied' })).toBeVisible();
  expect(await page.evaluate(async () => navigator.clipboard.readText())).toBe(request.promptText);
  await expect(page.getByRole('main').getByText(COPY_RECORDED)).toBeVisible();
}

/** Follows the banner to the import of the request, then pastes, checks and saves its result. */
async function importFromBanner(page: Page, seeded: RequestToDo): Promise<void> {
  const { player, request } = seeded;
  await bannerOf(page).getByRole('link', { name: 'Paste result' }).click();
  await expect(page).toHaveURL(`/backtests/${String(request.id)}/import`);
  const main = page.getByRole('main');
  await expect(main.getByRole('link', { name: request.reference, exact: true })).toBeVisible();
  await expect(main.getByRole('link', { name: player.name, exact: true })).toBeVisible();

  await page.getByRole('textbox', { name: 'Pasted text' }).fill(pastedResult(seeded));
  await page.getByRole('button', { name: 'Check', exact: true }).click();
  await page.getByRole('checkbox', { name: PARTIAL_IMPORT }).check();
  await page.getByRole('button', { name: 'Save accepted events' }).click();
  await expect(page).toHaveURL(/\/import\?import=\d+$/u);
}

/** Reads on the player page what the import brought: the profile, its coverage and its history. */
async function readPlayerPage(page: Page, { player, request }: RequestToDo): Promise<void> {
  await page
    .getByRole('region', { name: 'Summary' })
    .getByRole('link', { name: 'Open the player page' })
    .click();
  await expect(page).toHaveURL(`/players/${player.id}`);
  const block = page.getByRole('region', { name: 'Backtest', exact: true });
  await expect(block.getByText('Profiled', { exact: true })).toBeVisible();
  // The coverage lists every validated type, those of other journeys too.
  const mediaStorm = block
    .getByRole('region', { name: 'Coverage' })
    .getByRole('listitem')
    .filter({ has: page.getByText('Media storm', { exact: true }) });
  await expect(mediaStorm.getByText(COVERED, { exact: true })).toBeVisible();
  const history = block.getByRole('region', { name: 'Import history' });
  await expect(history.getByText(request.reference)).toBeVisible();
}

/** Opens the request from the list of the imported ones, where its player names it, and reads its status. */
async function openImportedRequest(page: Page, { player, request }: RequestToDo): Promise<void> {
  await page.getByRole('navigation').getByRole('link', { name: 'More', exact: true }).click();
  await expect(page).toHaveURL('/more');
  await page.getByRole('main').getByRole('link', { name: 'Backtest requests' }).click();
  await expect(page).toHaveURL('/backtests');
  await page.getByRole('combobox', { name: 'Status' }).selectOption({ label: 'Imported' });
  await page.getByRole('button', { name: 'Show the requests' }).click();
  await expect(page).toHaveURL(/[?&]status=imported(?:&|$)/u);

  await page.getByRole('main').getByRole('link', { name: player.name, exact: true }).click();

  await expect(page).toHaveURL(`/backtests/${String(request.id)}`);
  const status = page
    .getByRole('main')
    .getByRole('definition')
    .filter({ hasText: /^Imported$/u });
  await expect(status).toBeVisible();
}

test.describe('the backtest round trip', () => {
  test('[IMP-01] [CA-IHM-05] [IHM-39] [IHM-40] goes from the copied prompt to the player page through the banner of Home, which another device shows too, and which then names the request copied before', async ({
    page,
    request: server,
    browser,
    accessibility,
    instance,
  }) => {
    test.setTimeout(ROUND_TRIP_MS);
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await moveClockOn(server);
    const { second: copiedBefore } = await instance.seed('own-copied-requests');
    await moveClockOn(server);
    const seeded = await instance.seed('own-request-to-do');
    await logInAsOwner(page);

    await copyPrompt(page, seeded);
    await goHome(page);
    await expect(bannerOf(page)).toContainText(seeded.player.name);

    const other = await browser.newContext();
    const otherPage = await other.newPage();
    await accessibility.watch(otherPage);
    await logInAsOwner(otherPage);
    await expect(bannerOf(otherPage)).toContainText(seeded.player.name);
    await other.close();

    await importFromBanner(page, seeded);
    await readPlayerPage(page, seeded);
    await openImportedRequest(page, seeded);

    // Naming the request copied before proves that the banner has left the imported one: its
    // absence alone would pass while Home still loads.
    await goHome(page);
    await expect(bannerOf(page)).toContainText(copiedBefore.player.name);
  });
});
