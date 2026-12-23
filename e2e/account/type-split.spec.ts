// The split of a validated type into two new types, which withdraws the type and records a
// full recalculation, a state of the whole installation: journey-order.spec.ts runs it after
// the access journeys. It splits only the type of an instance of its own, logs in with the
// password they leave, and changes nothing of the account.
import { expect, test } from '../fixtures/test';
import { logInAsOwner } from './account-state';

import type { Locator } from '@playwright/test';

/** Writes a complete sheet named `name` in `sheet`, and confirms the eight points of its checklist. */
async function writeSheet(sheet: Locator, name: string): Promise<void> {
  await sheet.getByRole('textbox', { name: 'Name' }).fill(name);
  await sheet
    .getByRole('textbox', { name: 'Definition' })
    .fill('A public answer of the player to one person.');
  await sheet
    .getByRole('textbox', { name: 'Inclusion criteria' })
    .fill('The player names the person in public.');
  await sheet
    .getByRole('textbox', { name: 'Exclusion criteria' })
    .fill('A private message that the press reports.');
  await sheet
    .getByRole('textbox', { name: 'Dating rule' })
    .fill('The day of the first article that reports the answer.');
  await sheet
    .getByRole('textbox', { name: 'Example' })
    .fill('A player answers a columnist after a game.');
  await sheet.getByRole('combobox', { name: 'Documentation difficulty' }).selectOption('Medium');
  const points = sheet.getByRole('group', { name: 'Clean and datable checklist' });
  await expect(points.getByRole('checkbox')).toHaveCount(8);
  const boxes = await points.getByRole('checkbox').all();
  for (const point of boxes) {
    await point.check();
  }
}

/** Declares the journey of the split of a type, in journey-order.spec.ts. */
export function typeSplit(): void {
  test.describe('the split of a type', () => {
    test('[TAX-29] [TAX-12] [CL-TAX-09] validates two new sheets in one act, withdraws the type and leads to its events to distribute', async ({
      page,
      instance,
    }) => {
      const { eventType, eventCount } = await instance.seed('own-type-to-split');
      const coach = `Answer to a coach ${instance.key}`;
      const columnist = `Answer to a columnist ${instance.key}`;
      await logInAsOwner(page);

      await page.goto(`/types/${eventType.id}/split`);
      await writeSheet(page.getByRole('region', { name: 'Sheet 1' }), coach);
      await writeSheet(page.getByRole('region', { name: 'Sheet 2' }), columnist);
      await page
        .getByRole('checkbox', { name: 'The new types together cover more than this type' })
        .check();
      await page.getByRole('button', { name: 'Split the type' }).click();

      await expect(
        page.getByText(`${eventType.name} is withdrawn, split into these types:`),
      ).toBeVisible();
      await expect(page.getByRole('link', { name: coach })).toHaveAttribute(
        'href',
        `/types/answer-to-a-coach-${instance.key}`,
      );
      await expect(page.getByRole('link', { name: columnist })).toHaveAttribute(
        'href',
        `/types/answer-to-a-columnist-${instance.key}`,
      );
      await expect(
        page.getByRole('link', { name: `${String(eventCount)} events to distribute` }),
      ).toHaveAttribute('href', `/types/${eventType.id}/review-events`);
    });
  });
}
