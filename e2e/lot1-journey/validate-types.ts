// The validation of two of the nine proposals of a first start, through their sheets: a type
// that research looks for, and a type derived from the calendar.
import { expect } from '../fixtures/test';

import type { Page } from '@playwright/test';

const RESEARCH_TYPE = 'Media storm';
const CALENDAR_TYPE = "Player's birthday";
const VALIDATE = 'Validate this type';
// The eight points of the clean and datable checklist (TAX-12).
const POINT_COUNT = 8;
const DERIVATION_STARTED =
  'Its events are derived from the schedule: their derivation for the followed players started at its validation.';

/** Opens the list of the types from the navigation bar. */
async function openTypes(page: Page): Promise<void> {
  await page.getByRole('navigation').getByRole('link', { name: 'Types', exact: true }).click();
  await expect(page).toHaveURL('/types');
}

/** Goes from the list of the types, through the sheet of `name`, to its validation screen. */
async function openValidation(page: Page, name: string): Promise<void> {
  await openTypes(page);
  await page.getByRole('link', { name, exact: true }).click();
  // The sheet offers the validation twice, beside its decisions and where its versions will be.
  await page.getByRole('link', { name: VALIDATE }).first().click();
  await expect(page).toHaveURL(/\/types\/[a-z-]+\/validate$/u);
  await expect(page.getByRole('heading', { level: 1, name: 'Validation' })).toBeVisible();
  // The name of the type is the first element of the sheet to confirm.
  await expect(page.getByRole('definition').first()).toHaveText(name);
}

/** Validates the proposal named `name` from its sheet, each point of the checklist confirmed. */
async function validate(page: Page, name: string): Promise<void> {
  await openValidation(page, name);
  const checklist = page.getByRole('group', { name: 'Clean and datable checklist' });
  await expect(checklist.getByRole('checkbox')).toHaveCount(POINT_COUNT);
  const boxes = await checklist.getByRole('checkbox').all();
  for (const box of boxes) {
    await box.check();
  }
  await page.getByRole('button', { name: VALIDATE }).click();

  // The router keeps the screen of the type validated before, hidden, beside this one.
  await expect(page.getByText('This type is validated.').filter({ visible: true })).toBeVisible();
  await expect(checklist).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Open the type sheet' })).toBeVisible();
}

/** Validates a research type, then a calendar-derived one, and gives their names. */
export async function validateTypes(page: Page): Promise<readonly string[]> {
  await validate(page, RESEARCH_TYPE);
  // No player has an imported backtest yet, so the type has nobody to propose a supplement to.
  await expect(
    page.getByRole('heading', { name: 'No supplementary request proposed' }),
  ).toBeVisible();

  await validate(page, CALENDAR_TYPE);
  await expect(page.getByText(DERIVATION_STARTED)).toBeVisible();

  await openTypes(page);
  const validated = page.getByRole('region', { name: 'Validated', exact: true });
  await expect(validated.getByText('2 types')).toBeVisible();
  await expect(validated.getByRole('listitem')).toHaveCount(2);
  const names = [RESEARCH_TYPE, CALENDAR_TYPE];
  for (const name of names) {
    await expect(validated.getByRole('link', { name, exact: true })).toBeVisible();
  }
  return names;
}
