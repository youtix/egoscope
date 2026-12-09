import { expect, test } from './fixtures/test';

import type { Locator, Page } from '@playwright/test';

// The two themes that the app follows (IHM-63). Each project already runs one;
// every test here runs in both, on the desktop and on the phone.
const THEMES = ['light', 'dark'] as const;

// The address of the gallery with every field of the sample filter applied.
const APPLIED = /\/dev\/ui\?source=north-coast&title=&from=2026-11-18&to=2026-11-20&late=on$/u;
const END_ERROR = 'Choose an end date on or after the start date.';

/** The sample filter of the gallery, its search landmark. */
function sampleRuns(page: Page): Locator {
  return page.getByRole('search', { name: 'Sample runs' });
}

for (const colorScheme of THEMES) {
  test.describe(`the filter of the component gallery in the ${colorScheme} theme`, () => {
    test.use({ colorScheme });

    test.beforeEach(async ({ page }) => {
      const response = await page.goto('/dev/ui');

      expect(response?.status()).toBe(200);
      await expect(sampleRuns(page)).toBeVisible();
    });

    test('[IHM-18] [IHM-61] applies a source, a period and a mark on its own address, each field showing its value', async ({
      page,
    }) => {
      const filter = sampleRuns(page);
      await filter.getByRole('combobox', { name: 'Source' }).selectOption('North Coast Wire');
      await filter.getByLabel('Start date').fill('2026-11-18');
      await filter.getByLabel('End date').fill('2026-11-20');
      await filter.getByRole('checkbox', { name: 'Late runs only' }).check();
      const apply = filter.getByRole('button', { name: 'Apply the filters' });
      await apply.click();

      await expect(page).toHaveURL(APPLIED);
      await expect(filter.getByRole('combobox', { name: 'Source' })).toHaveValue('north-coast');
      await expect(filter.getByRole('searchbox', { name: 'Title contains' })).toHaveValue('');
      await expect(filter.getByLabel('Start date')).toHaveValue('2026-11-18');
      await expect(filter.getByLabel('End date')).toHaveValue('2026-11-20');
      await expect(filter.getByRole('checkbox', { name: 'Late runs only' })).toBeChecked();
      await expect(filter.getByRole('link', { name: 'Clear the filters' })).toBeVisible();
      await expect(apply).toBeFocused();
      await expect(apply).toBeInViewport();
    });

    test('[TRV-72] [IHM-61] refuses an end before the start, in a summary that takes the focus and names the end date', async ({
      page,
    }) => {
      const filter = sampleRuns(page);
      await filter.getByLabel('Start date').fill('2026-11-20');
      await filter.getByLabel('End date').fill('2026-11-18');
      await filter.getByRole('button', { name: 'Apply the filters' }).click();

      const summary = filter.getByRole('alert', { name: 'The filters were not applied' });
      await expect(summary).toBeFocused();
      await expect(summary.getByRole('link', { name: END_ERROR })).toBeVisible();
      const end = filter.getByLabel('End date');
      await expect(end).toHaveAttribute('aria-invalid', 'true');
      await expect(end).toHaveAccessibleDescription(END_ERROR);
      await expect(filter.getByLabel('Start date')).not.toHaveAttribute('aria-invalid');
    });

    test('[IHM-18] clears every field by its link, and the back button gives the applied filter back', async ({
      page,
    }) => {
      await page.goto('/dev/ui?source=north-coast&title=&from=2026-11-18&to=2026-11-20&late=on');
      const filter = sampleRuns(page);
      // What the owner typed and did not apply gives way to each address in turn.
      await filter.getByRole('searchbox', { name: 'Title contains' }).fill('rookie');
      await filter.getByLabel('Start date').fill('2026-11-19');
      await filter.getByRole('checkbox', { name: 'Late runs only' }).uncheck();
      await filter.getByRole('link', { name: 'Clear the filters' }).click();

      await expect(page).toHaveURL(/\/dev\/ui$/u);
      await expect(filter.getByRole('combobox', { name: 'Source' })).toHaveValue('');
      await expect(filter.getByRole('searchbox', { name: 'Title contains' })).toHaveValue('');
      await expect(filter.getByLabel('Start date')).toHaveValue('');
      await expect(filter.getByLabel('End date')).toHaveValue('');
      await expect(filter.getByRole('checkbox', { name: 'Late runs only' })).not.toBeChecked();
      await expect(filter.getByRole('link', { name: 'Clear the filters' })).toHaveCount(0);

      await page.goBack();

      await expect(page).toHaveURL(APPLIED);
      await expect(filter.getByRole('combobox', { name: 'Source' })).toHaveValue('north-coast');
      await expect(filter.getByRole('searchbox', { name: 'Title contains' })).toHaveValue('');
      await expect(filter.getByLabel('Start date')).toHaveValue('2026-11-18');
      await expect(filter.getByLabel('End date')).toHaveValue('2026-11-20');
      await expect(filter.getByRole('checkbox', { name: 'Late runs only' })).toBeChecked();
    });
  });
}
