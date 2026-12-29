// The switch of a doubtful-case criterion of a validated type, off then back on, each through
// its confirmation. It runs after every journey of a lower number; it logs in with the
// password that the access journeys leave, changes only the type of its own instance, and
// leaves that type with no criterion switched off, two entries in the history of its sheet
// and the recalculations that the switches asked for.
import { expect, test } from '../fixtures/test';
import { logInAsOwner } from './account-state';

const SAVE = 'Save the criterion';
const CONFIRM = 'Save and recalculate';
const SAVED = 'Criterion saved.';

test.describe('the switch of a doubtful-case criterion', () => {
  test.beforeEach(async ({ page }) => {
    await logInAsOwner(page);
  });

  test('[IHM-37] [CL-TAX-17] switches a criterion off once confirmed, then back to none', async ({
    page,
    instance,
  }) => {
    const { eventType } = await instance.seed('own-type-to-modify');
    const address = `/types/${eventType.id}/edit`;
    const criterion = page.getByRole('combobox', { name: 'Criterion switched off' });

    await page.goto(address);
    await criterion.selectOption({ label: 'Unusual stakes' });
    await page.getByRole('button', { name: SAVE }).click();
    await expect(page.getByRole('alertdialog')).toContainText(
      'After this change, all profiles will be recalculated.',
    );
    await page.getByRole('button', { name: CONFIRM }).click();
    await expect(page.getByText(SAVED)).toBeVisible();
    await page.reload();
    await expect(criterion).toHaveValue('unusual_stakes');

    await criterion.selectOption({ label: 'None' });
    await page.getByRole('button', { name: SAVE }).click();
    await page.getByRole('button', { name: CONFIRM }).click();
    await expect(page.getByText(SAVED)).toBeVisible();
    await page.reload();
    await expect(criterion).toHaveValue('');
  });
});
