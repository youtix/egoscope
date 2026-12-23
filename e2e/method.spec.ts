import { assertNoBettingWords } from '@/lib/wording';

import { expect, test } from './fixtures/test';

// The counter and the evaluated pairs are values of the whole installation that other
// journeys change on this shared server: the journey asserts that a number is shown, never
// which one (the unit tests prove the values).
const COUNT = /^[\d,]+$/u;
const CHANCE_SENTENCE =
  /^Verdicts chance alone would produce: about [\d,.]+ at least possible, about [\d,.]+ probable\.$/u;
const PITFALL_TITLES = [
  'Small samples',
  'Regression to the mean',
  'Many comparisons',
  'High-stakes game',
  'Bias of press stories',
  'Decisions made after seeing the result',
];

test.describe('Method and limits', () => {
  test('[VUE-09] [CA-VUE-09] [IHM-69] opens from the More menu and reads the hypothesis, the five known limits, the two caution notes with the chance figures and the withdrawn-events counter', async ({
    page,
  }) => {
    await page.goto('/more');

    await page.getByRole('link', { name: 'Method and limits' }).click();

    await expect(page).toHaveURL(/\/method$/u);
    await expect(page.getByRole('heading', { level: 1, name: 'Method and limits' })).toBeVisible();
    await expect(
      page.getByRole('region', { name: 'Conditional hypothesis' }).getByRole('paragraph'),
    ).toHaveCount(4);
    await expect(
      page.getByText(/^Until a player has enough cases for a verdict of his own/u),
    ).toBeVisible();
    await expect(
      page.getByRole('region', { name: 'Known limits' }).getByRole('listitem'),
    ).toHaveCount(5);
    const caution = page.getByRole('region', { name: 'Caution notes' });
    await expect(caution.getByText(/^Chosen population\./u)).toBeVisible();
    await expect(caution.getByText(/^Many profiles\./u)).toBeVisible();
    await expect(caution.getByRole('term')).toHaveText('Evaluated pairs');
    await expect(caution.getByRole('definition')).toHaveText(COUNT);
    await expect(caution.getByText(CHANCE_SENTENCE)).toBeVisible();
    const withdrawn = page.getByRole('region', { name: 'Withdrawn events' });
    await expect(withdrawn.getByText(COUNT)).toBeVisible();
    await expect(
      withdrawn.getByText(
        "Events withdrawn or declined for sensitivity, deleted players' events included; one fact can count more than once.",
      ),
    ).toBeVisible();
  });

  test('[IHM-69] [CL-STA-06] [CL-SEN-11] states the source notes and opens each interpretation pitfall', async ({
    page,
  }) => {
    await page.goto('/method');

    const notes = page.getByRole('region', { name: 'Notes on the data' });
    await expect(notes.getByRole('listitem')).toHaveText([
      'The source rounds minutes to the nearest minute.',
      'The stats source does not report ejections, so an ejection is flagged only if you notice it.',
    ]);
    const pitfalls = page.getByRole('region', { name: 'Interpretation pitfalls' });
    for (const title of PITFALL_TITLES) {
      await pitfalls.getByText(title, { exact: true }).click();
    }

    await expect(pitfalls.getByRole('term').filter({ hasText: 'What remains' })).toHaveCount(
      PITFALL_TITLES.length,
    );
    await expect(
      pitfalls.getByText(
        'The app does not correct verdicts for the number of pairs examined, it shows that number. The attention you give to striking profiles stays a bias.',
      ),
    ).toBeVisible();
  });

  test('[VUE-02] [IHM-50] words the whole page without a betting term', async ({ page }) => {
    await page.goto('/method');
    for (const title of PITFALL_TITLES) {
      await page.getByText(title, { exact: true }).click();
    }

    const text = await page.getByRole('main').innerText();

    expect(() => {
      assertNoBettingWords(text);
    }).not.toThrow();
  });
});
