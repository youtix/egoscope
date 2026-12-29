// The modification of a validated sheet, formal then substantive, which creates a version of
// a type of the installation. It runs after every journey of a lower number; it logs in with
// the password that the access journeys leave, changes only the type of its own instance, and
// leaves on this server that validated research type at version 2, with one event to
// requalify, which no later journey may assume absent.
import { expect, test } from '../fixtures/test';
import { logInAsOwner } from './account-state';

const QUALIFY = 'Qualify the change';
const SAVE = 'Save the change';
const REASON = /^Reason for the change/u;

test.describe('the modification of a validated sheet', () => {
  test.beforeEach(async ({ page }) => {
    await logInAsOwner(page);
  });

  test('[TAX-21] [TAX-22] [TAX-25] saves a formal change without a version, then a narrowing whose events are to requalify', async ({
    page,
    instance,
  }) => {
    const { eventType } = await instance.seed('own-type-to-modify');

    await page.goto(`/types/${eventType.id}/edit`);
    await expect(page.getByRole('heading', { name: eventType.name })).toBeVisible();
    await page
      .getByRole('textbox', { name: /^Example/u })
      .fill('A player leaves practice before the end of the drills.');
    await page.getByRole('button', { name: QUALIFY }).click();
    await expect(page.getByRole('radio', { name: 'Formal change' })).toBeChecked();
    await page.getByRole('textbox', { name: REASON }).fill('A clearer example.');
    await page.getByRole('button', { name: SAVE }).click();
    await expect(page.getByText('Formal change saved, without a new version.')).toBeVisible();

    await page
      .getByRole('textbox', { name: /^Definition/u })
      .fill('A player leaves a practice closed to the press before its end.');
    await page.getByRole('button', { name: QUALIFY }).click();
    await expect(page.getByRole('radio', { name: 'Substantive change' })).toBeChecked();
    await page.getByRole('radio', { name: 'Narrows the type' }).check();
    await page.getByRole('textbox', { name: REASON }).fill('Open practices no longer count.');
    await page.getByRole('button', { name: SAVE }).click();

    await expect(page.getByText('Substantive change saved as version 2.')).toBeVisible();
    await expect(page.getByText('1 event to requalify under the new version.')).toBeVisible();
    await page.getByRole('link', { name: 'Review the events to requalify' }).click();
    await expect(page).toHaveURL(`/types/${eventType.id}/review-events`);
  });
});
