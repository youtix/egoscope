// The merge of validated types, whose types change the proposals and the coverage of the
// whole installation, so it runs in the account project, after every journey of a lower
// number. It logs in with the password that the access journeys leave, chooses only among the
// types of its own instances, and leaves the account as it found it: the choice writes nothing.
import { expect, test } from '../fixtures/test';
import { logInAsOwner } from './account-state';

import type { Locator, Page } from '@playwright/test';

const CHOOSE = 'Choose these types';
const SUMMARY = 'These types were not chosen';

/** A type of the instance, by its place among the three. */
type OwnType = Readonly<{ id: string; name: string }>;

/** The three types of the instance, in the order it wrote them. */
function threeTypes(types: readonly OwnType[]): readonly [OwnType, OwnType, OwnType] {
  const [first, second, third] = types;
  if (first === undefined || second === undefined || third === undefined) {
    throw new Error('The instance wrote fewer than three types.');
  }
  return [first, second, third];
}

/** The box of `type` among the types to merge. */
const boxOf = (page: Page, type: OwnType): Locator =>
  page.getByRole('checkbox', { name: type.name, exact: true });

/** The choice of `type` as the surviving type. */
const survivorOf = (page: Page, type: OwnType): Locator =>
  page.getByRole('radio', { name: type.name, exact: true });

/** Sends the choice as it stands, and waits for the reason of its refusal. */
async function sendRefused(page: Page, reason: string): Promise<void> {
  await page.getByRole('button', { name: CHOOSE }).click();
  await expect(page.getByRole('alert', { name: SUMMARY })).toContainText(reason);
}

test.describe('the merge of types', () => {
  test.beforeEach(async ({ page }) => {
    await logInAsOwner(page);
  });

  test('[TAX-27] [CL-TAX-20] refuses an incomplete choice, shows the chosen types and the surviving type, and changes the choice', async ({
    page,
    instance,
  }) => {
    const written = await instance.seed('own-types-to-merge');
    const [rift, feud, standoff] = threeTypes(written.types);

    await page.goto('/types/merge');
    await expect(page.getByRole('heading', { level: 1, name: 'Merge' })).toBeVisible();

    await boxOf(page, rift).check();
    await sendRefused(page, 'Choose two types or more to merge.');

    await boxOf(page, feud).check();
    await sendRefused(page, 'Choose the surviving type among the types to merge.');

    await survivorOf(page, standoff).check();
    await sendRefused(
      page,
      'The surviving type is not among the types to merge: tick it too, or choose another surviving type.',
    );

    await expect(boxOf(page, rift)).toBeChecked();
    await expect(boxOf(page, feud)).toBeChecked();
    await expect(boxOf(page, standoff)).not.toBeChecked();
    await survivorOf(page, feud).check();
    await page.getByRole('button', { name: CHOOSE }).click();

    const params = `type=${feud.id}&type=${rift.id}&survivor=${feud.id}`;
    await expect(page).toHaveURL(`/types/merge?${params}`);
    await expect(page.getByRole('heading', { level: 2, name: 'Chosen types' })).toBeVisible();
    const main = page.getByRole('main');
    await expect(main.getByText('Surviving type', { exact: true })).toBeVisible();
    await expect(main.getByText('Absorbed types', { exact: true })).toBeVisible();
    await expect(main.getByRole('listitem')).toHaveText([rift.name]);
    const links = main.getByRole('link');
    await expect(links).toHaveText([feud.name, rift.name, 'Change the choice']);
    await expect(links.nth(0)).toHaveAttribute('href', `/types/${feud.id}`);
    await expect(links.nth(1)).toHaveAttribute('href', `/types/${rift.id}`);
    await expect(links.nth(2)).toHaveAttribute('href', '/types/merge');

    await page.getByRole('link', { name: 'Change the choice' }).click();

    await expect(page).toHaveURL('/types/merge');
    await expect(boxOf(page, rift)).not.toBeChecked();
    await expect(boxOf(page, feud)).not.toBeChecked();
    await expect(boxOf(page, standoff)).not.toBeChecked();
    await expect(survivorOf(page, feud)).not.toBeChecked();
    await expect(page.getByRole('alert', { name: SUMMARY })).toHaveCount(0);
  });

  test('[TAX-27] shows the first step without a reason and with nothing ticked after a refused address left by Types then Merge', async ({
    page,
    instance,
  }) => {
    const written = await instance.seed('own-types-to-merge');
    const [rift] = threeTypes(written.types);

    await page.goto(`/types/merge?type=${rift.id}&survivor=${rift.id}`);
    await expect(page.getByRole('alert', { name: SUMMARY })).toContainText(
      'Choose two types or more to merge.',
    );
    await expect(boxOf(page, rift)).toBeChecked();
    await expect(survivorOf(page, rift)).toBeChecked();

    await page.getByRole('link', { name: 'Types', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Types' })).toBeVisible();
    await page.getByRole('link', { name: 'Merge', exact: true }).click();

    await expect(page).toHaveURL('/types/merge');
    await expect(boxOf(page, rift)).not.toBeChecked();
    await expect(survivorOf(page, rift)).not.toBeChecked();
    await expect(page.getByRole('alert', { name: SUMMARY })).toHaveCount(0);
  });
});
