// The display settings on the shared server, on the phone and the desktop: only what saves
// nothing, since the zone and the research tool address are settings of the whole
// installation. Their saves are journeys of the account project
// (e2e/account/journey-020-settings-display.spec.ts).
import { expect, test } from './fixtures/test';

const TOKYO = 'Tokyo time, zone Asia/Tokyo';

test.describe('the display settings', () => {
  test('[IHM-14] [TRV-27] [CL-IHM-04] announces the clock times of the scheduled tasks in the chosen zone, and its cancel saves nothing', async ({
    page,
  }) => {
    await page.goto('/settings/display');
    const zone = page.getByRole('combobox', { name: 'Time zone' });
    const inForce = await zone.inputValue();

    await zone.selectOption(TOKYO);
    await page.getByRole('button', { name: 'Change the time zone' }).click();
    const announcement = page.getByRole('alertdialog', {
      name: 'Change the time zone to Tokyo time?',
    });
    await expect(announcement.getByRole('listitem')).toHaveText([
      /^Schedule and statistics update from \d{2}:\d{2}, with its cut-off at \d{2}:\d{2} Tokyo time$/u,
      /^Data purge at \d{2}:\d{2} Tokyo time$/u,
      /^Backup .+ at \d{2}:\d{2} Tokyo time$/u,
    ]);
    await announcement.getByRole('button', { name: 'Keep the current time zone' }).click();

    await expect(announcement).toBeHidden();
    await page.reload();
    await expect(zone).toHaveValue(inForce);
  });

  test('[IHM-44] [CL-TRV-16] refuses an address that is not https, with the bounds, and keeps it in the field', async ({
    page,
  }) => {
    await page.goto('/settings/display');
    const address = page.getByRole('textbox', { name: 'Research tool address' });

    await address.fill('http://research.example/start');
    await page.getByRole('button', { name: 'Save the address' }).click();

    await expect(
      page.getByRole('alert', { name: 'The research tool address was not saved' }),
    ).toBeVisible();
    await expect(address).toHaveAccessibleDescription(
      /Research tool address accepts empty, or an https address of at most 2,000 characters\.$/u,
    );
    await expect(address).toHaveValue('http://research.example/start');
  });

  test("[CL-IHM-05] chooses at first the zone that the offer's address asks for, and announces it", async ({
    page,
  }) => {
    await page.goto('/settings/display?zone=America%2FNew_York');
    await expect(page.getByRole('combobox', { name: 'Time zone' })).toHaveValue('America/New_York');

    await page.getByRole('button', { name: 'Change the time zone' }).click();

    const announcement = page.getByRole('alertdialog', {
      name: 'Change the time zone to New York time?',
    });
    await expect(announcement).toBeVisible();
    await announcement.getByRole('button', { name: 'Keep the current time zone' }).click();
    await expect(announcement).toBeHidden();
  });
});
