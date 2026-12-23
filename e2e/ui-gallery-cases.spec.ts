import { expect, test } from './fixtures/test';

import type { Locator, Page } from '@playwright/test';

// The two themes that the app follows (IHM-63). Each project already runs one;
// every test here runs in both, on the desktop and on the phone.
const THEMES = ['light', 'dark'] as const;

// The definitions of glossary section 7.7 that the first labels of the case list open.
const CASE_DEFINITION = 'An event and its measured game, the unit every calculation counts.';
const MEASURED_GAME_DEFINITION = 'The first game the player played after the event became public.';

/** The section of the gallery that shows the case list and the verdict history. */
function casesSection(page: Page): Locator {
  return page.getByRole('region', { name: 'Case list and verdict history' });
}

/** Opens the definition of `term` with one tap of its first label, and closes it with another. */
async function tapOpensAndCloses(page: Page, term: Locator, definition: string): Promise<void> {
  const shown = page.getByText(definition, { exact: true });
  await expect(shown).toBeHidden();

  await term.click();
  await expect(shown).toBeVisible();
  await term.click();
  await expect(shown).toBeHidden();
}

for (const colorScheme of THEMES) {
  test.describe(`the case list and the verdict history of the gallery in the ${colorScheme} theme`, () => {
    test.use({ colorScheme });

    test.beforeEach(async ({ page }) => {
      const response = await page.goto('/dev/ui');

      expect(response?.status()).toBe(200);
      await expect(casesSection(page)).toBeVisible();
    });

    test('[IHM-15] [CL-IHM-26] [IHM-24] opens the definitions of the first labels of the case list, its later labels plain', async ({
      page,
    }) => {
      const section = casesSection(page);
      const heading = section.getByRole('heading', { level: 3, name: /^Cases/u }).first();
      await tapOpensAndCloses(
        page,
        heading.getByRole('button', { name: 'Cases', exact: true }),
        CASE_DEFINITION,
      );
      const measuredGame = section.getByRole('button', { name: 'Measured game', exact: true });
      await expect(measuredGame).toHaveCount(1);
      await tapOpensAndCloses(page, measuredGame, MEASURED_GAME_DEFINITION);
      await expect(
        section.getByRole('term').filter({ hasText: /^Measured game$/u }),
      ).not.toHaveCount(0);
    });

    test('[IHM-15] [CL-IHM-26] [SEN-37] writes the terms of the verdict history plain, the verdict figure above having opened them', async ({
      page,
    }) => {
      const section = casesSection(page);
      const history = section.getByRole('list', { name: 'Verdict history' });
      await expect(history.getByRole('listitem')).toHaveCount(3);
      await expect(history.getByRole('button')).toHaveCount(0);
      await expect(history.getByRole('term').filter({ hasText: /^Verdict$/u })).toHaveCount(3);
      await expect(page.getByRole('button', { name: 'Verdict', exact: true })).toHaveCount(1);
    });
  });
}
