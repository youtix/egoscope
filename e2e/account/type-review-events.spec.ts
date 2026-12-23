// The events to review of a type, which change the validated types of the whole
// installation: the journey seeds types of its own, validated, so it runs on the account
// server, where no journey reads every validated type. journey-order.spec.ts runs it after
// the display settings; it logs in with the password that the access journeys leave and
// changes nothing of the account. It leaves the rows of its instance: the events it kept,
// under their new types, and the counts of its choices on the versions of its types.
import { expect, test } from '../fixtures/test';
import { logInAsOwner } from './account-state';

import type { Locator, Page } from '@playwright/test';

/** The row of the event whose description is `description`, on the list of its type. */
const rowOf = (page: Page, description: string): Locator =>
  page.getByRole('listitem').filter({ hasText: description });

/** The item `index` of `list`, which the instance writes: a missing one is a bug of the seed. */
function nth<T>(list: readonly T[], index: number): T {
  const item = list[index];
  if (item === undefined) {
    throw new Error(`The instance holds no item ${String(index)} of this list.`);
  }
  return item;
}

/** Erases the event of `row` through both questions, as one that fits no type (CL-TAX-09). */
async function erase(page: Page, row: Locator): Promise<void> {
  await row.getByRole('button', { name: 'Erase the event' }).click();
  const first = page.getByRole('alertdialog', { name: 'Erase this event?' });
  await first.getByRole('button', { name: 'Continue erasing' }).click();
  const second = page.getByRole('alertdialog', { name: 'Erase this event for good?' });
  await second.getByRole('button', { name: 'Erase the event for good' }).click();
}

/** Declares the journey of the events to review, in journey-order.spec.ts. */
export function typeReviewEvents(): void {
  test.describe('the events to review of a type', () => {
    test('[TAX-25] [TAX-26] [TAX-29] [CA-TAX-12] settles each event of a narrowed type and of a split type by one choice of each kind', async ({
      page,
      instance,
    }) => {
      const { narrowed, split, target } = await instance.seed('own-events-to-review');
      const conforming = nth(narrowed.events, 0);
      const reassigned = nth(narrowed.events, 1);
      const erased = nth(narrowed.events, 2);
      const distributed = nth(split.events, 0);
      const fitsNone = nth(split.events, 1);
      const newType = nth(split.into, 0);
      await logInAsOwner(page);

      await page.goto(`/types/${narrowed.id}/review-events`);
      await expect(page.getByRole('heading', { level: 1, name: 'Events to review' })).toBeVisible();
      await expect(page.getByRole('link', { name: narrowed.name })).toBeVisible();
      for (const { description } of narrowed.events) {
        await expect(rowOf(page, description).getByText('To requalify')).toBeVisible();
      }

      const keep = rowOf(page, conforming.description);
      await keep.getByRole('radio', { name: 'Conforms to the new version' }).check();
      await keep.getByRole('button', { name: 'Save the choice' }).click();
      await expect(keep).toHaveCount(0);

      const move = rowOf(page, reassigned.description);
      await move.getByRole('radio', { name: 'Reassigned to another validated type' }).check();
      await move
        .getByRole('combobox', { name: 'Validated type' })
        .selectOption({ label: target.name });
      await move.getByRole('button', { name: 'Save the choice' }).click();
      await expect.soft(move).toHaveText('');
      await expect(move).toHaveCount(0);

      await erase(page, rowOf(page, erased.description));
      await expect(page.getByRole('heading', { name: 'No events to review' })).toBeVisible();

      await page.goto(`/types/${split.id}/review-events`);
      await expect(page.getByRole('link', { name: split.name })).toBeVisible();
      const give = rowOf(page, distributed.description);
      await expect(give.getByText('To distribute')).toBeVisible();
      await give.getByRole('combobox', { name: 'New type' }).selectOption({ label: newType.name });
      await give.getByRole('button', { name: 'Give the event this type' }).click();
      await expect(give).toHaveCount(0);

      await erase(page, rowOf(page, fitsNone.description));
      await expect(page.getByRole('heading', { name: 'No events to review' })).toBeVisible();
    });
  });
}
