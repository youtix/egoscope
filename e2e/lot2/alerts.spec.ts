import { assertNoBettingWords } from '@/lib/wording';

import { expect, test } from '../fixtures/test';

import type { Locator, Page } from '@playwright/test';

// The scenarios of the alerts world that this journey reads, each left as it is once applied:
// an open sheet that expects a game, a closed sheet whose outcome confirmed its forecast, and a
// late sheet beside a canceled one, all of the profiled player, Ansel Varga.
const SCENARIOS = ['open-alert-sheet', 'closed-sheet-with-outcome', 'late-and-canceled-sheets'];
const ANSEL = 'Ansel Varga';
const SCREEN = '/alerts';

/** The sheets of a section of the history that the owner sees. */
const sheetsOf = (page: Page, section: string): Locator =>
  page.getByRole('list', { name: section, exact: true }).getByRole('listitem');

// This journey only reads, and asserts only sheets of its world, found by what they show: other
// journeys add sheets to the same history.
test.describe('the alert history', () => {
  test('[IHM-33] [ALE-28] [IHM-50] filters the seeded sheets by player, then by late mark, and opens one from its line', async ({
    page,
  }) => {
    const seeded = await page.request.post('/api/test/seed', { data: { scenarios: SCENARIOS } });
    expect(seeded.ok()).toBe(true);
    await page.goto(SCREEN);
    await expect(page.getByRole('heading', { level: 1, name: 'Alerts' })).toBeVisible();

    await page.getByRole('combobox', { name: 'Player' }).selectOption({ label: ANSEL });
    await page.getByRole('button', { name: 'Show the alert sheets' }).click();

    await expect(page).toHaveURL(/[?&]player=[0-9a-f-]{36}/u);
    await expect(page.getByRole('link', { name: 'Clear the filters' })).toBeVisible();
    const open = sheetsOf(page, 'Open')
      .filter({ hasText: 'Media storm' })
      .filter({ hasText: 'possible, increase' })
      .filter({ has: page.getByText('Expected game', { exact: true }) })
      .filter({ hasNot: page.getByText('Late', { exact: true }) });
    await expect(open.first()).toBeVisible();
    const closed = sheetsOf(page, 'Closed').filter({ hasText: 'Confirmed' });
    await expect(closed.first()).toBeVisible();
    await expect(closed.first().getByText('+0.50', { exact: true })).toBeVisible();
    await expect(
      sheetsOf(page, 'Canceled').filter({ hasText: 'All events dismissed' }).first(),
    ).toBeVisible();
    assertNoBettingWords(await page.getByRole('main').innerText());

    await page.getByRole('checkbox', { name: 'Late sheets only' }).check();
    await page.getByRole('button', { name: 'Show the alert sheets' }).click();

    await expect(page).toHaveURL(/[?&]late=on/u);
    const late = sheetsOf(page, 'Open').filter({ has: page.getByText('Late', { exact: true }) });
    await expect(late.first()).toBeVisible();

    await late
      .first()
      .getByRole('link', { name: /^Sheet no\. \d+$/u })
      .click();

    await expect(page).toHaveURL(/\/alerts\/\d+$/u);
    await expect(page.getByRole('heading', { level: 1, name: 'Alert sheet' })).toBeVisible();
  });
});
