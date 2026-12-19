import { expect, test } from './fixtures/test';

const UPDATED = 'Request updated. Its prompt was produced again under the same reference.';
const REDUCED = 'Request reduced. Its prompt was produced again under the same reference.';
const OFFLINE_REASON = 'Unavailable offline: connect to the internet to do this.';
// The offer of the 2024-25 season, which the shared scenario stores and the instance's
// later season ends: "2024-25, ending <date>".
const OFFER_2024_25 = /^2024-25, ending (?<end>.+)$/u;

test.describe('the request page', () => {
  test.beforeEach(async ({ request }) => {
    // The shared scenario stores the 2024-25 season, which a reduction offers.
    const answer = await request.post('/api/test/seed', {
      data: { scenarios: ['profiled-player'] },
    });
    expect(answer.status(), 'The seed control refused the scenario').toBe(200);
  });

  test('[IHM-27] [BKT-14] [BKT-15] [CL-BKT-09] shows a request of its own, updates it, reduces it to a season, and cancels it with a reason', async ({
    page,
    instance,
  }) => {
    const { player, request } = await instance.seed('own-request-to-edit');

    await page.goto(`/backtests/${String(request.id)}`);

    await expect(page.getByText('Times in Paris time')).toBeVisible();
    await expect(page.getByRole('link', { name: player.name })).toBeVisible();
    // The prompt below also names the reference, inside its whole text.
    await expect(page.getByText(request.reference, { exact: true })).toBeVisible();
    await expect(page.getByText('To do', { exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Paste result' })).toHaveAttribute(
      'href',
      `/backtests/${String(request.id)}/import`,
    );

    await page.getByRole('button', { name: 'Update' }).click();
    await expect(page.getByText(UPDATED)).toBeVisible();

    await expect(page.getByRole('button', { name: 'Reduce' })).toBeDisabled();
    const offer = page.getByRole('option', { name: OFFER_2024_25 });
    await expect(offer).toBeAttached();
    const end = OFFER_2024_25.exec((await offer.textContent()) ?? '')?.groups?.['end'] ?? '';
    await page
      .getByRole('combobox', { name: 'End the periods with a season' })
      .selectOption({ value: '2024-25' });
    await page.getByRole('button', { name: 'Reduce' }).click();
    await expect(page.getByText(REDUCED)).toBeVisible();
    await expect(page.getByText(new RegExp(` to ${end}$`, 'u'))).toBeVisible();
    // The reduced request offers its own choices: none is made yet.
    await expect(page.getByRole('button', { name: 'Reduce' })).toBeDisabled();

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
