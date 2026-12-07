import { expect, test } from './fixtures/test';

import type { APIRequestContext } from '@playwright/test';

// The scenario of the statistics and sensitivity world that writes a case of every
// status, among them a historical case excluded for the high stakes of its game.
const EVERY_STATUS = 'player-with-cases-of-every-status';
// How many case numbers the search reads at a time: a whole batch that shows no case
// ends it, past the newest case of the server, however many the other journeys wrote.
const BATCH = 20;
// A label that only the page of an existing case writes: "This item no longer exists"
// cannot tell, since every page of the app carries its not-found screen in its payload.
const CASE_SHOWN = 'Reference instant';
const NO_LONGER_EXISTS = 'This item no longer exists';
// The largest integer identifier, which no case of a fresh server reaches (CL-IHM-19).
const LARGEST_IDENTIFIER = 2_147_483_647;
const GAP_DEFINITION =
  "How far the measured game's performance index is from the season mean, in season standard deviations.";

/** The pages of the case numbers `numbers`, each as the server writes it. */
async function casePages(request: APIRequestContext, numbers: readonly number[]) {
  return Promise.all(
    numbers.map(async (number) => {
      const response = await request.get(`/cases/${String(number)}`);
      return response.text();
    }),
  );
}

/**
 * The number of the newest case excluded for the high stakes of its game, read from the
 * case pages themselves: the search reads them by batches until a batch shows no case,
 * so that it finds the copy that the journey has just seeded, the last that a seed
 * wrote, however many cases the other journeys wrote before it.
 */
async function newestExcludedCase(request: APIRequestContext): Promise<number | null> {
  let newest: number | null = null;
  for (let from = 1; ; from += BATCH) {
    const numbers = Array.from({ length: BATCH }, (_, index) => from + index);
    const pages = await casePages(request, numbers);
    if (pages.every((page) => !page.includes(CASE_SHOWN))) {
      return newest;
    }
    const found = numbers.filter(
      (_, index) =>
        pages[index]?.includes('Excluded (doubtful case)') === true &&
        pages[index].includes('Game stakes: High'),
    );
    newest = found.at(-1) ?? newest;
  }
}

test.describe('the case detail', () => {
  test('[IHM-25] [IHM-46] [IHM-52] [SEN-18] [CL-SEN-11] shows a seeded excluded case with its origin, its gap, its context and its criterion', async ({
    page,
  }) => {
    const seeded = await page.request.post('/api/test/seed', {
      data: { scenarios: [EVERY_STATUS] },
    });
    expect(seeded.ok()).toBe(true);
    const caseNumber = await newestExcludedCase(page.request);
    expect(caseNumber).not.toBeNull();

    await page.goto(`/cases/${String(caseNumber)}`);

    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Case detail');
    await expect(page.getByText('Times in Paris time')).toBeVisible();
    await expect(page.getByText('Historical', { exact: true })).toBeVisible();
    await expect(page.getByText('Excluded (doubtful case)')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Criteria met' })).toBeVisible();
    await expect(page.getByText('Game stakes: High')).toBeVisible();
    await expect(page.getByText('Research', { exact: true }).first()).toBeVisible();
    await expect(
      page.getByText(
        'The stats source does not report ejections, so an ejection is flagged only if you notice it.',
      ),
    ).toBeVisible();
    await expect(page.getByRole('link', { name: 'Open the event' })).toBeVisible();

    await page.getByRole('button', { name: 'Gap' }).click();

    await expect(page.getByText(GAP_DEFINITION)).toBeVisible();
  });

  test('[CL-IHM-19] says that an item no longer exists for a case number that names no case', async ({
    page,
  }) => {
    await page.goto(`/cases/${String(LARGEST_IDENTIFIER)}`);

    await expect(page.getByRole('heading', { level: 1 })).toHaveText(NO_LONGER_EXISTS);
    await expect(page.getByRole('link', { name: 'Go to Home' })).toHaveAttribute('href', '/');
  });
});
