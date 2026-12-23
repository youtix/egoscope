import { assertNoBettingWords } from '@/lib/wording';

import { expect, test } from './fixtures/test';

import type { Locator, Page } from '@playwright/test';

// The scenario of the statistics and sensitivity world that writes a profiled player with
// cases of every status: Ansel Varga, with his profiles of the media storm and of his
// birthday, which no journey changes.
const EVERY_STATUS = 'player-with-cases-of-every-status';
const ANSEL = 'Ansel Varga';
const ANSEL_ID = '0f6c2a4e-8b1d-4c3f-9a7e-5d2b1c0e9f01';
// The expected counts of the whole installation, whatever the other journeys add.
const CHANCE_SENTENCE =
  /^Verdicts chance alone would produce: about [\d,.]+ at least possible, about [\d,.]+ probable\.$/u;

// The terms that label the filter, each with its definition of glossary section 7.7.
const FILTER_TERMS = [
  ['Verdict', 'The conclusion of a profile or a trend: probable, possible or inconclusive.'],
  ['Player', 'An NBA player you put on the follow list.'],
  ['Type', 'A category of events, defined by a type sheet you validated.'],
] as const;

/** The line of Ansel Varga's profile of `type` on the list. */
function anselLine(page: Page, type: string): Locator {
  return page
    .getByRole('main')
    .getByRole('article')
    .filter({ has: page.getByRole('heading', { level: 2, name: ANSEL, exact: true }) })
    .filter({ has: page.getByText(type, { exact: true }) });
}

/** Chooses `option` in the filter `name` and applies the filters, as the owner does. */
async function filterBy(page: Page, name: string, option: string): Promise<void> {
  await page.getByRole('combobox', { name }).selectOption({ label: option });
  await page.getByRole('button', { name: 'Show the profiles' }).click();
}

// This journey only reads, on the shared server: it narrows the list to the seeded player's
// lines and asserts those and the shape of the summary, never a total that other journeys
// add to.
test.describe('the profile list', () => {
  test('[IHM-49] [CA-IHM-12] [SEN-41] filters the seeded profiles by player and by verdict, with the active filter and the total', async ({
    page,
  }) => {
    const seeded = await page.request.post('/api/test/seed', {
      data: { scenarios: [EVERY_STATUS] },
    });
    expect(seeded.ok()).toBe(true);
    await page.goto('/profiles');
    await expect(page.getByRole('heading', { level: 1, name: 'Profiles' })).toBeVisible();
    const main = page.getByRole('main');
    await expect(main.getByText(/^\d+ profiles? in all$/u)).toBeVisible();
    await expect(main.getByText(CHANCE_SENTENCE)).toBeVisible();

    await filterBy(page, 'Player', ANSEL);

    await expect(page).toHaveURL(new RegExp(`[?&]player=${ANSEL_ID}(?:&|$)`, 'u'));
    await expect(main.getByText(/^\d+ "Ansel Varga" profiles? of \d+$/u)).toBeVisible();
    const storm = anselLine(page, 'Media storm');
    await expect(storm.getByText('inconclusive', { exact: true })).toBeVisible();
    await expect(storm.getByText('7 valid cases', { exact: true })).toBeVisible();
    await expect(
      anselLine(page, "Player's birthday").getByText(
        /^inconclusive for this player \(\d+ valid cases? of the 5 needed\)$/u,
      ),
    ).toBeVisible();

    await filterBy(page, 'Verdict', 'Inconclusive');

    await expect(page).toHaveURL(/[?&]verdict=inconclusive(?:&|$)/u);
    await expect(
      main.getByText(/^\d+ "inconclusive and Ansel Varga" profiles? of \d+$/u),
    ).toBeVisible();
    await expect(storm).toBeVisible();
    await expect(anselLine(page, "Player's birthday")).toBeVisible();
    assertNoBettingWords(await main.innerText());

    await filterBy(page, 'Verdict', 'Probable');

    await expect(page).toHaveURL(/[?&]verdict=probable(?:&|$)/u);
    await expect(
      main.getByText(/^\d+ "probable and Ansel Varga" profiles? of \d+$/u),
    ).toBeVisible();
    await expect(storm).toHaveCount(0);
    await expect(main.getByRole('link', { name: 'Clear the filters' })).toBeVisible();

    await filterBy(page, 'Verdict', 'All verdicts');

    await expect(main.getByText(/^\d+ "Ansel Varga" profiles? of \d+$/u)).toBeVisible();
    await storm.getByRole('link', { name: 'Open the profile of Media storm' }).click();

    await expect(page).toHaveURL(new RegExp(`/players/${ANSEL_ID}/profiles/media-storm$`, 'u'));
    await expect(page.getByRole('heading', { level: 1, name: 'Profile detail' })).toBeVisible();
  });

  test('[IHM-15] [CL-IHM-26] opens the definition of each term of the filter beside its label', async ({
    page,
  }) => {
    await page.goto('/profiles');
    const filter = page.getByRole('search', { name: 'Profiles' });

    for (const [name, definition] of FILTER_TERMS) {
      const text = filter.getByText(definition, { exact: true });
      await filter.getByRole('button', { name, exact: true }).click();
      await expect(text).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(text).toBeHidden();
    }
  });

  test('[IHM-18] serves the last page for a page past it, and shows the first page of a new filter', async ({
    page,
  }) => {
    const seeded = await page.request.post('/api/test/seed', {
      data: { scenarios: [EVERY_STATUS] },
    });
    expect(seeded.ok()).toBe(true);
    const main = page.getByRole('main');
    const storm = anselLine(page, 'Media storm');
    const birthday = anselLine(page, "Player's birthday");

    await page.goto(`/profiles?player=${ANSEL_ID}&page=2`);

    await expect(storm).toBeVisible();
    await expect(birthday).toBeVisible();
    await expect(main.getByRole('navigation', { name: 'Pages of the profiles' })).toHaveCount(0);

    await filterBy(page, 'Verdict', 'Inconclusive');

    await expect(page).toHaveURL(/[?&]verdict=inconclusive(?:&|$)/u);
    await expect(page).toHaveURL(new RegExp(`[?&]player=${ANSEL_ID}(?:&|$)`, 'u'));
    await expect(page).not.toHaveURL(/[?&]page=/u);
    await expect(storm).toBeVisible();
  });
});
