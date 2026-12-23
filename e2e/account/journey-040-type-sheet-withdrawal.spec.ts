// The withdrawal of a type from its sheet, which requests a full recalculation of the whole
// installation. It runs after every journey of a lower number; it logs in with the password
// that the access journeys leave and withdraws a validated type of its own, which no other
// journey reads. The type stays withdrawn, and the journey waits for no recalculation.
import { expect, test } from '../fixtures/test';
import { logInAsOwner } from './account-state';

const WITHDRAW = 'Withdraw this type';
const REASON = 'Covered by the media storm.';

test.describe('the withdrawal of a type from its sheet', () => {
  test.beforeEach(async ({ page }) => {
    await logInAsOwner(page);
  });

  test('[TAX-10] [TAX-31] [SEN-19] [CL-TAX-11] refuses a withdrawal without its reason, then withdraws a validated type of its own and shows it archived with its reason', async ({
    page,
    instance,
  }) => {
    const { type } = await instance.seed('own-type-to-withdraw');

    await page.goto(`/types/${type.id}`);

    await expect(page.getByRole('heading', { level: 1, name: 'Type sheet' })).toBeVisible();
    await expect(page.getByText(type.name, { exact: true })).toBeVisible();
    const reason = page.getByRole('textbox', { name: /^Reason for the withdrawal/u });

    await page.getByRole('button', { name: WITHDRAW }).click();

    await expect(reason).toHaveAccessibleDescription(/Type the reason for the withdrawal\./u);
    await expect(page.getByText('The type was not withdrawn')).toBeVisible();

    await reason.fill(REASON);
    await page.getByRole('button', { name: WITHDRAW }).click();

    await expect(page.getByText('Withdrawn', { exact: true })).toBeVisible();
    await expect(page.getByText('Archived', { exact: true })).toBeVisible();
    await expect(page.getByText(REASON, { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: WITHDRAW })).toBeHidden();
  });
});
