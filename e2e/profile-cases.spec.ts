import { assertNoBettingWords } from '@/lib/wording';

import { expect, test } from './fixtures/test';

import type { Page } from '@playwright/test';

// The scenario of the statistics and sensitivity world that writes a profiled player with
// cases of every status: Ansel Varga, seven valid historical media storms, one excluded
// for unusual stakes, one not measurable, one awaiting the check of its precedence, and
// one change of the profile's verdict.
const EVERY_STATUS = 'player-with-cases-of-every-status';
const ANSEL = 'Ansel Varga';
const PROFILE = /\/players\/[0-9a-f-]{36}\/profiles\/media-storm$/u;

/** Opens the profile of Ansel Varga's media storms from the Players screen, as the owner finds it. */
async function openTheProfile(page: Page): Promise<void> {
  await page.goto('/players');
  await page.getByRole('combobox', { name: 'Status' }).selectOption({ label: 'Active' });
  await page.getByRole('searchbox', { name: 'Search by name' }).fill(ANSEL);
  await page.getByRole('button', { name: 'Show the players' }).click();
  // The filtered list is a new address: its link, not the one of the list before it.
  await expect(page).toHaveURL(/[?&]q=Ansel\+Varga(?:&|$)/u);
  await page.getByRole('link', { name: ANSEL, exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Player page' })).toBeVisible();
  await page.getByRole('link', { name: 'Open the profile of Media storm' }).click();
  await expect(page).toHaveURL(PROFILE);
  await expect(page.getByRole('heading', { level: 1, name: 'Profile detail' })).toBeVisible();
}

// This journey only reads: it asserts what the seeded world fixes, and its filter
// changes only its own address.
test.describe('the cases of a profile', () => {
  test('[IHM-24] [SEN-40] [IHM-48] [IHM-46] [SEN-37] [VUE-05] lists the cases of a seeded profile by status with its verdict history, filters them by origin and opens one', async ({
    page,
  }) => {
    const seeded = await page.request.post('/api/test/seed', {
      data: { scenarios: [EVERY_STATUS] },
    });
    expect(seeded.ok()).toBe(true);
    await openTheProfile(page);

    // The router keeps the pages it came from, hidden, beside the profile detail.
    const main = page.getByRole('main').filter({ visible: true });
    const shown = (text: string) => main.getByText(text, { exact: true }).filter({ visible: true });
    const group = (name: string, count: number) =>
      main.getByRole('heading', {
        level: 3,
        name: new RegExp(String.raw`^${name}\s?${String(count)}$`, 'u'),
      });
    await expect(group('Valid cases', 7)).toBeVisible();
    await expect(group('Excluded cases', 1)).toBeVisible();
    await expect(group('Cases not measurable', 1)).toBeVisible();
    await expect(group('Cases awaiting their game', 1)).toBeVisible();
    // Every case of the world is historical; the choices of the filter are no fact.
    await expect(
      main.getByRole('definition').filter({ hasText: /^Historical$/u, visible: true }),
    ).toHaveCount(10);
    // The summary above names the same reasons in its tally: each is read in its group.
    const region = (name: string) =>
      main.getByRole('region', { name: new RegExp(`^${name}`, 'u') });
    await expect(
      region('Excluded cases').getByText('Unusual stakes', { exact: true }),
    ).toBeVisible();
    await expect(
      region('Cases not measurable').getByText('Season not covered by the source', { exact: true }),
    ).toBeVisible();
    await expect(
      region('Cases awaiting their game').getByText('Precedence to verify', { exact: true }),
    ).toBeVisible();
    await expect(main.getByRole('link', { name: 'Open the case' })).toHaveCount(10);
    const history = main.getByRole('list', { name: 'Verdict history' });
    await expect(history.getByRole('listitem')).toHaveCount(1);
    const change = history.getByRole('definition');
    await expect(change.nth(0)).toHaveText('Before possible, increaseAfter inconclusive');
    await expect(change.nth(1)).toHaveText(/After Low$/u);
    await expect(change.nth(2)).toHaveText('Parameter change');
    assertNoBettingWords(await main.innerText());

    const filter = main.getByRole('search', { name: 'Cases by origin' });
    await filter.getByRole('combobox', { name: 'Origin' }).selectOption({ label: 'Tracked' });
    await filter.getByRole('button', { name: 'Show the cases' }).click();

    await expect(page).toHaveURL(/[?&]origin=tracked(?:&|$)/u);
    await expect(
      main.getByRole('heading', { level: 3, name: 'No case of this origin' }),
    ).toBeVisible();
    await expect(shown('0 "Tracked" cases of 10')).toBeVisible();
    // The four groups stay, each counted empty, below the reason (IHM-48).
    await expect(group('Valid cases', 0)).toBeVisible();
    await expect(group('Cases awaiting their game', 0)).toBeVisible();
    await expect(main.getByRole('link', { name: 'Open the case' })).toHaveCount(0);

    await filter.getByRole('link', { name: 'Clear the filters' }).click();

    await expect(page).toHaveURL(PROFILE);
    await expect(group('Valid cases', 7)).toBeVisible();

    await main.getByRole('link', { name: 'Open the case' }).first().click();

    await expect(page).toHaveURL(/\/cases\/\d+$/u);
    await expect(page.getByRole('heading', { level: 1, name: 'Case detail' })).toBeVisible();
  });
});
