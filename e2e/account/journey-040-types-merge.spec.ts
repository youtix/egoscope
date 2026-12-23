// The merge of validated types, whose types change the proposals and the coverage of the
// whole installation, so it runs in the account project, after the journeys before it in
// journey-order.spec.ts. It logs in with the password that the access journeys left, chooses
// only among the types of its own instance, and leaves the account as it found it: the choice
// writes nothing.
import { expect, test } from '../fixtures/test';
import { logInAsOwner } from './account-state';

import type { Page } from '@playwright/test';

const CHOOSE = 'Choose these types';
const SUMMARY = 'These types cannot be merged';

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

/** Sends the choice as it stands, and waits for the reason of its refusal. */
async function sendRefused(page: Page, reason: string): Promise<void> {
  await page.getByRole('button', { name: CHOOSE }).click();
  await expect(page.getByRole('alert', { name: SUMMARY })).toContainText(reason);
}

/** Declares the journeys of the merge of types, in journey-order.spec.ts. */
export function typesMerge(): void {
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
      const box = (type: OwnType) => page.getByRole('checkbox', { name: type.name, exact: true });
      const survivor = (type: OwnType) => page.getByRole('radio', { name: type.name, exact: true });

      await page.goto('/types/merge');
      await expect(page.getByRole('heading', { level: 1, name: 'Merge' })).toBeVisible();

      await box(rift).check();
      await sendRefused(page, 'Choose two types or more to merge.');

      await box(feud).check();
      await sendRefused(page, 'Choose the surviving type among the types to merge.');

      await survivor(standoff).check();
      await sendRefused(
        page,
        'The surviving type is not among the types to merge: tick it too, or choose another surviving type.',
      );

      await expect(box(rift)).toBeChecked();
      await expect(box(feud)).toBeChecked();
      await expect(box(standoff)).not.toBeChecked();
      await survivor(feud).check();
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
      await expect(box(rift)).not.toBeChecked();
      await expect(box(feud)).not.toBeChecked();
      await expect(box(standoff)).not.toBeChecked();
      await expect(survivor(feud)).not.toBeChecked();
      await expect(page.getByRole('alert', { name: SUMMARY })).toHaveCount(0);
    });
  });
}
