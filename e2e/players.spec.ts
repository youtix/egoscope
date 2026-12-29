import { expect, test } from './fixtures/test';

import type { Locator, Page } from '@playwright/test';

// The invented players that the scenarios below seed, all active: Ansel Varga, profiled
// and imported; Corwin Ashgrove, without a backtest; Soren Vail, his request to do.
const ANSEL = 'Ansel Varga';
const CORWIN = 'Corwin Ashgrove';
const SOREN = 'Soren Vail';

/** Asks the Players screen for the players of `status` whose name matches `name`. */
async function search(page: Page, name: string, status = 'Active'): Promise<void> {
  await page.getByRole('combobox', { name: 'Status' }).selectOption({ label: status });
  await page.getByRole('searchbox', { name: 'Search by name' }).fill(name);
  await page.getByRole('button', { name: 'Show the players' }).click();
}

/** The item of the listed player named `name`. */
const itemOf = (page: Page, name: string): Locator =>
  page.getByRole('listitem').filter({ has: page.getByRole('link', { name, exact: true }) });

// The state of a first start, without any player, is checked in e2e/first-start/: on this
// shared server, these tests find by name the players that they seeded.
test.describe('Players', () => {
  test.beforeEach(async ({ request }) => {
    const answer = await request.post('/api/test/seed', {
      data: { scenarios: ['profiled-player', 'player-without-backtest', 'request-to-do'] },
    });
    expect(answer.ok()).toBe(true);
  });

  test('[JOU-28] [IHM-21] shows a player found by name with his team, status and backtest status', async ({
    page,
  }) => {
    await page.goto('/players');
    await search(page, SOREN);

    await expect(page).toHaveURL(/[?&]q=Soren\+Vail(?:&|$)/u);
    await expect(itemOf(page, SOREN).getByRole('definition')).toContainText([
      'Redstone Comets',
      'Active',
      'Request to do',
    ]);
    await expect(itemOf(page, CORWIN)).toHaveCount(0);
  });

  test('[IHM-18] filters the players by status, keeping the name searched', async ({ page }) => {
    await page.goto('/players');
    await search(page, CORWIN);
    // His link is on the unfiltered list too: only the address says that the search has
    // loaded, after which the form shows what it applies and the next choice holds.
    await expect(page).toHaveURL(/[?&]q=Corwin\+Ashgrove(?:&|$)/u);
    await expect(page.getByRole('link', { name: CORWIN, exact: true })).toBeVisible();

    await search(page, CORWIN, 'Paused');

    await expect(page).toHaveURL(/[?&]status=paused(?:&|$)/u);
    await expect(page.getByRole('combobox', { name: 'Status' })).toHaveValue('paused');
    await expect(page.getByRole('searchbox', { name: 'Search by name' })).toHaveValue(CORWIN);
    await expect(page.getByRole('link', { name: CORWIN, exact: true })).toHaveCount(0);
  });

  test('[IHM-21] [IHM-17] opens the page of a player from his name', async ({ page }) => {
    await page.goto('/players');
    await search(page, ANSEL);
    await expect(page).toHaveURL(/[?&]q=Ansel\+Varga(?:&|$)/u);

    await page.getByRole('link', { name: ANSEL, exact: true }).click();

    await expect(page).toHaveURL(/\/players\/[0-9a-f-]{36}$/u);
    await expect(page.getByRole('heading', { level: 1, name: 'Player page' })).toBeVisible();
  });
});
