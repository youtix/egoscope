import { assertNoBettingWords } from '@/lib/wording';

import { expect, test } from './fixtures/test';

// The scenario of the statistics and sensitivity world that writes the general trend of the
// media storm over the cases of Ansel Varga, all historical: seven valid ones, one excluded,
// one not measurable and one awaiting the check of its precedence.
const TREND = 'general-trend-with-history';
const ANSEL_CASES = 10;
const SHEET = /\/types\/media-storm$/u;
const SCREEN = /\/types\/media-storm\/trend$/u;

// This journey only reads, and its filter changes only its own address. The other journeys
// of the server add media storms of other players and run the recalculation, so it asserts
// the reminder, the heading of the history and Ansel Varga's cases, never a count of the trend.
test.describe('the general trend of a type', () => {
  test('[SEN-30] [SEN-28] [SEN-40] [IHM-46] opens the trend from the type sheet with its reminder, lists the cases of a player, filters them by origin and opens one', async ({
    page,
  }) => {
    const seeded = await page.request.post('/api/test/seed', { data: { scenarios: [TREND] } });
    expect(seeded.ok()).toBe(true);
    await page.goto('/types/media-storm');
    await expect(page).toHaveURL(SHEET);
    // The decisions of the sheet and its trend block each link to the trend, at one address.
    await page.getByRole('link', { name: 'Open the general trend' }).first().click();
    await expect(page).toHaveURL(SCREEN);

    // The router keeps the pages it came from, hidden, beside the trend.
    const main = page.getByRole('main').filter({ visible: true });
    await expect(main.getByRole('heading', { level: 1, name: /^General trend/u })).toBeVisible();
    // The type sheet, kept hidden, writes the same reminder.
    await expect(
      main
        .getByText('The general trend describes all observed players, not any one of them.', {
          exact: true,
        })
        .filter({ visible: true }),
    ).toBeVisible();
    await expect(main.getByRole('heading', { level: 2, name: 'Verdict history' })).toBeVisible();
    // A case is an item of the list with its link; its player and its origin are its facts.
    const hisCases = main
      .getByRole('listitem')
      .filter({ has: page.getByRole('definition').filter({ hasText: /^Ansel Varga$/u }) })
      .filter({ has: page.getByRole('link', { name: 'Open the case' }) });
    await expect(hisCases).toHaveCount(ANSEL_CASES);
    await expect(
      hisCases.filter({
        has: page.getByRole('definition').filter({ hasText: /^Historical$/u }),
      }),
    ).toHaveCount(ANSEL_CASES);
    assertNoBettingWords(await main.innerText());

    const filter = main.getByRole('search', { name: 'Cases by origin' });
    await filter.getByRole('combobox', { name: 'Origin' }).selectOption({ label: 'Tracked' });
    await filter.getByRole('button', { name: 'Show the cases' }).click();

    await expect(page).toHaveURL(/[?&]origin=tracked(?:&|$)/u);
    await expect(main.getByText(/^\d+ "Tracked" cases? of \d+$/u)).toBeVisible();
    await expect(hisCases).toHaveCount(0);

    await filter.getByRole('link', { name: 'Clear the filters' }).click();

    await expect(page).toHaveURL(SCREEN);
    await expect(hisCases).toHaveCount(ANSEL_CASES);

    await hisCases.first().getByRole('link', { name: 'Open the case' }).click();

    await expect(page).toHaveURL(/\/cases\/\d+$/u);
    await expect(page.getByRole('heading', { level: 1, name: 'Case detail' })).toBeVisible();
  });
});
