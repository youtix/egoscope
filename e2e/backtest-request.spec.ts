import { expect, test } from './fixtures/test';

const UPDATED = 'Request updated. Its prompt was produced again under the same reference.';
const REDUCED = 'Request reduced. Its prompt was produced again under the same reference.';
const OFFLINE_REASON = 'Unavailable offline: connect to the internet to do this.';
// The period of the media storm once reduced to the end of the 2024-25 season, whose last
// game the shared scenario stores in 2025.
const TO_2024_25 = /^From Tue 24 Oct 2023 to \w{3} \d{1,2} \w{3} 2025$/u;

test.describe('the request page', () => {
  test.beforeEach(async ({ request }) => {
    // The shared scenario stores the 2024-25 season, which a reduction offers.
    const answer = await request.post('/api/test/seed', {
      data: { scenarios: ['profiled-player'] },
    });
    expect(answer.status(), 'The seed control refused the scenario').toBe(200);
  });

  test('[IHM-27] [BKT-14] [BKT-15] shows a request of its own, updates it, reduces it to a season, and cancels it with a reason', async ({
    page,
    instance,
  }) => {
    const { player, request } = await instance.seed('own-request-to-edit');

    await page.goto(`/backtests/${String(request.id)}`);

    await expect(page.getByText('Times in Paris time')).toBeVisible();
    await expect(page.getByRole('link', { name: player.name })).toBeVisible();
    await expect(page.getByText(request.reference)).toBeVisible();
    await expect(page.getByText('To do', { exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Paste result' })).toHaveAttribute(
      'href',
      `/backtests/${String(request.id)}/import`,
    );

    await page.getByRole('button', { name: 'Update' }).click();
    await expect(page.getByText(UPDATED)).toBeVisible();

    const reduce = page.getByRole('button', { name: 'Reduce' });
    await expect(reduce).toBeDisabled();
    await page
      .getByRole('combobox', { name: 'End the periods with a season' })
      .selectOption({ value: '2024-25' });
    await reduce.click();
    await expect(page.getByText(REDUCED)).toBeVisible();
    await expect(page.getByText(TO_2024_25)).toBeVisible();

    await page.context().setOffline(true);
    await expect(page.getByRole('button', { name: 'Update' })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Cancel request' })).toBeDisabled();
    await expect(page.getByText(OFFLINE_REASON).first()).toBeVisible();
    await page.context().setOffline(false);

    await page.getByRole('textbox', { name: 'Reason' }).fill('Research done by hand.');
    await page.getByRole('button', { name: 'Cancel request' }).click();
    await page
      .getByRole('alertdialog', { name: 'Cancel this request?' })
      .getByRole('button', { name: 'Cancel the request' })
      .click();

    await expect(page.getByText('Canceled', { exact: true })).toBeVisible();
    await expect(page.getByText('Research done by hand.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Update' })).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Paste result' })).toBeVisible();
  });
});
