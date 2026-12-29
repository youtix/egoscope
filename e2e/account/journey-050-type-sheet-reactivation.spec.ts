// The reactivation of a withdrawn type from its sheet, which requests a full recalculation of
// the whole installation. It logs in with the password that the access journeys leave, and
// withdraws then reactivates a validated type of its own, which no other journey reads. The
// type ends validated, as it was seeded, and the journey waits for no recalculation.
import { expect, test } from '../fixtures/test';
import { logInAsOwner } from './account-state';

const WITHDRAW = 'Withdraw this type';
const REACTIVATE = 'Reactivate this type';
const LEFT_UNCHECKED = 'No fact belongs both to this type and to another validated type.';
const PUBLIC_FACT = 'The type is recognized by a public, observable fact.';
const OTHER_POINTS = [
  PUBLIC_FACT,
  'The criteria allow a yes-or-no decision.',
  'The fact targets a player by name.',
  'No criterion depends on the measured game.',
  'The dating rule gives a single reference date, established by a dated press source.',
  'The documentation difficulty is given.',
  'The example names no real person.',
];

test.describe('the reactivation of a type from its sheet', () => {
  test.beforeEach(async ({ page }) => {
    await logInAsOwner(page);
  });

  test('[TAX-10] [TAX-32] [CL-TAX-11] refuses a reactivation with a point left unchecked, then validates the withdrawn type again', async ({
    page,
    instance,
  }) => {
    const { type } = await instance.seed('own-type-to-withdraw');

    await page.goto(`/types/${type.id}`);
    await page
      .getByRole('textbox', { name: 'Reason', exact: true })
      .fill('Covered by the media storm.');
    await page.getByRole('button', { name: WITHDRAW }).click();

    await expect(page.getByText('Withdrawn', { exact: true })).toBeVisible();

    for (const point of OTHER_POINTS) {
      await page.getByRole('checkbox', { name: point }).check();
    }
    await page.getByRole('button', { name: REACTIVATE }).click();

    const unconfirmed = page.getByRole('checkbox', { name: LEFT_UNCHECKED });
    await expect(unconfirmed).toHaveAccessibleDescription(
      `Confirm this point before you go on: ${LEFT_UNCHECKED}`,
    );
    await expect(page.getByText('The type was not reactivated')).toBeVisible();
    await expect(page.getByRole('checkbox', { name: PUBLIC_FACT })).toBeChecked();

    await unconfirmed.check();
    await page.getByRole('button', { name: REACTIVATE }).click();

    await expect(page.getByText('Validated', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: WITHDRAW })).toBeVisible();
    await expect(page.getByRole('button', { name: REACTIVATE })).toBeHidden();
  });
});
