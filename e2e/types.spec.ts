import { expect, test } from './fixtures/test';

import type { Locator, Page } from '@playwright/test';

// The one-sentence definition of the dating rule (glossary section 7.7).
const DATING_RULE_DEFINITION =
  'The part of a type sheet that says how an event of the type gets its reference date, and whether its events are known in advance.';
// The two seeded calendar-derived types (CL-TAX-20), and their mark.
const BIRTHDAY = "Player's birthday";
const FORMER_TEAM = 'Game against a former team';
const CALENDAR_MARK = 'derived from the calendar';

/** The "derived from the calendar" mark of the listed type named `name`, whatever its group. */
const calendarMarkOf = (page: Page, name: string): Locator =>
  page
    .getByRole('listitem')
    .filter({ has: page.getByRole('link', { name, exact: true }) })
    .getByRole('definition')
    .filter({ hasText: CALENDAR_MARK });

// The state of a first start is checked in e2e/first-start/: on this shared server, these
// tests hold whatever the other journeys seeded before them.
test.describe('Types', () => {
  // The reference data, the nine candidate types, whatever the other journeys seeded.
  test.beforeEach(async ({ request }) => {
    const answer = await request.post('/api/test/seed', { data: { scenarios: [] } });
    expect(answer.ok()).toBe(true);
  });

  test('[IHM-31] [CL-TAX-20] marks the two calendar-derived types and opens the definition of their dating rule', async ({
    page,
  }) => {
    await page.goto('/types');

    await expect(calendarMarkOf(page, BIRTHDAY)).toBeVisible();
    await expect(calendarMarkOf(page, FORMER_TEAM)).toBeVisible();
    await page.getByRole('button', { name: 'Dating rule' }).click();

    await expect(page.getByText(DATING_RULE_DEFINITION)).toBeVisible();
  });

  test('[IHM-31] opens the sheet of a type from its name', async ({ page }) => {
    await page.goto('/types');

    await page.getByRole('link', { name: 'Media storm', exact: true }).click();

    await expect(page).toHaveURL(/\/types\/media-storm$/u);
    await expect(page.getByRole('heading', { level: 1, name: 'Type sheet' })).toBeVisible();
  });

  test('[IHM-31] opens the exploration from "Explore new types"', async ({ page }) => {
    await page.goto('/types');

    await page.getByRole('link', { name: 'Explore new types' }).click();

    await expect(page).toHaveURL(/\/types\/explore$/u);
    await expect(page.getByRole('heading', { level: 1, name: 'Explore new types' })).toBeVisible();
  });
});
