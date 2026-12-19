// The saves of the display settings, which change settings of the whole installation: the
// zone and the research tool address. journey-order.spec.ts runs it after the access
// journeys; it logs in with the password they leave, and puts both settings back, Paris
// time and no address, whatever step fails.
import { expect, test } from '../fixtures/test';
import { logInAsOwner } from './account-state';

import type { Page } from '@playwright/test';

const SAVE_ADDRESS = 'Save the address';

/** Puts back Paris time and no research tool address, from the display settings. */
async function putBack(page: Page): Promise<void> {
  await page.goto('/settings/display?zone=Europe%2FParis');
  const change = page.getByRole('button', { name: 'Change the time zone' });
  if (await change.isEnabled()) {
    await change.click();
    await page.getByRole('button', { name: 'Save the new time zone' }).click();
    await expect(page.getByText('Time zone saved')).toBeVisible();
  }
  await page.getByRole('textbox', { name: 'Research tool address' }).fill('');
  await page.getByRole('button', { name: SAVE_ADDRESS }).click();
  await expect(page.getByText('Research tool address saved')).toBeVisible();
}

/** Declares the journeys of the display settings, in journey-order.spec.ts. */
export function settingsDisplay(): void {
  test.describe('the saves of the display settings', () => {
    test.beforeEach(async ({ page }) => {
      await logInAsOwner(page);
    });

    test.afterEach(async ({ page }) => {
      await putBack(page);
    });

    test('[IHM-14] [TRV-27] [CL-IHM-04] saves a new zone once its announcement is confirmed, and names instants in it', async ({
      page,
    }) => {
      await page.goto('/settings/display');
      await page
        .getByRole('combobox', { name: 'Time zone' })
        .selectOption('New York time, zone America/New_York');
      await page.getByRole('button', { name: 'Change the time zone' }).click();
      const announcement = page.getByRole('alertdialog', {
        name: 'Change the time zone to New York time?',
      });
      await expect(announcement.getByRole('listitem')).toHaveText([
        'Schedule and statistics update from 15:00, with its cut-off at 20:00 New York time',
        'Data purge at 04:00 New York time',
        'Backup Monday at 05:00 New York time',
      ]);

      await announcement.getByRole('button', { name: 'Save the new time zone' }).click();

      await expect(page.getByText('Time zone saved')).toBeVisible();
      await page.reload();
      await expect(page.getByRole('combobox', { name: 'Time zone' })).toHaveValue(
        'America/New_York',
      );
      await expect(page.getByRole('definition')).toHaveText(
        /^\w+day \d{1,2} \w+ \d{4}, \d{2}:\d{2} New York time$/u,
      );
    });

    test('[IHM-44] saves a research tool address, and clears it with an empty field', async ({
      page,
    }) => {
      await page.goto('/settings/display');
      const address = page.getByRole('textbox', { name: 'Research tool address' });

      await address.fill('https://research.example/start');
      await page.getByRole('button', { name: SAVE_ADDRESS }).click();
      await expect(page.getByText('Research tool address saved')).toBeVisible();
      await page.reload();
      await expect(address).toHaveValue('https://research.example/start');

      await address.fill('');
      await page.getByRole('button', { name: SAVE_ADDRESS }).click();
      await expect(page.getByText('Research tool address saved')).toBeVisible();
      await page.reload();
      await expect(address).toHaveValue('');
    });
  });
}
