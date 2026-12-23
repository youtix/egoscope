import { assertNoBettingWords } from '@/lib/wording';

import { expect, test } from './fixtures/test';

import type { Page } from '@playwright/test';

// The scenario of the statistics and sensitivity world that writes a profiled player with
// cases of every status: Ansel Varga, whose seven valid media storms are all historical.
const EVERY_STATUS = 'player-with-cases-of-every-status';
const ANSEL = 'Ansel Varga';

/** Opens the page of Ansel Varga from the Players screen, as the owner finds him. */
async function openAnsel(page: Page): Promise<void> {
  await page.goto('/players');
  await page.getByRole('combobox', { name: 'Status' }).selectOption({ label: 'Active' });
  await page.getByRole('searchbox', { name: 'Search by name' }).fill(ANSEL);
  await page.getByRole('button', { name: 'Show the players' }).click();
  // The filtered list is a new address: its link, not the one of the list before it.
  await expect(page).toHaveURL(/[?&]q=Ansel\+Varga(?:&|$)/u);
  await page.getByRole('link', { name: ANSEL, exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Player page' })).toBeVisible();
}

// This journey only reads: it asserts what the seeded world fixes, never the guide's
// state, which the other journeys of the shared server change.
test.describe('the profile detail', () => {
  test('[IHM-24] [IHM-45] [IHM-46] [SEN-20] [SEN-42] [IHM-50] shows the summary of a seeded profile with its tally, its checks and the method notice', async ({
    page,
  }) => {
    const seeded = await page.request.post('/api/test/seed', {
      data: { scenarios: [EVERY_STATUS] },
    });
    expect(seeded.ok()).toBe(true);
    await openAnsel(page);

    await page.getByRole('link', { name: 'Open the profile of Media storm' }).click();

    await expect(page).toHaveURL(/\/players\/[0-9a-f-]{36}\/profiles\/media-storm$/u);
    await expect(page.getByRole('heading', { level: 1, name: 'Profile detail' })).toBeVisible();
    const main = page.getByRole('main');
    // The router keeps the player page it came from, hidden, beside the profile detail.
    const shownText = (text: string) => main.getByText(text).filter({ visible: true });
    // The player and the type of the profile, among the facts of the summary.
    const facts = main.getByRole('definition');
    await expect(facts.filter({ hasText: /^Ansel Varga$/u })).toBeVisible();
    await expect(facts.filter({ hasText: /^Media storm$/u })).toBeVisible();
    await expect(shownText('7 valid cases: 7 historical')).toBeVisible();
    await expect(main.getByRole('heading', { level: 2, name: 'Tally' })).toBeVisible();
    await expect(main.getByRole('heading', { level: 2, name: 'Checks' })).toBeVisible();
    await expect(shownText('Including excluded cases')).toBeVisible();
    await expect(shownText('Case threshold')).toBeVisible();
    await expect(shownText('Last calculation')).toBeVisible();
    assertNoBettingWords(await main.innerText());

    await main.getByRole('link', { name: 'Method and limits' }).click();

    await expect(page.getByRole('heading', { level: 1, name: 'Method and limits' })).toBeVisible();
  });
});
