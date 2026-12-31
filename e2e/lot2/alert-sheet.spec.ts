import { assertNoBettingWords } from '@/lib/wording';

import { expect, test } from '../fixtures/test';

import type { Locator, Page } from '@playwright/test';

// The scenarios of the alerts world that this journey reads, as `alerts.spec.ts` does: an open
// sheet that expects a game, a closed sheet whose outcome confirmed its forecast, and a late
// sheet, all of the profiled player, Ansel Varga.
const SCENARIOS = ['open-alert-sheet', 'closed-sheet-with-outcome', 'late-and-canceled-sheets'];
const ANSEL = 'Ansel Varga';
const STANDING_NOTICE =
  'This sheet describes past games. It does not predict the next game and is not a betting recommendation.';
const NO_LONGER_EXISTS = 'This item no longer exists';
// The largest number of an `alert_sheets` row, which no sheet of this server has.
const NO_SHEET_NUMBER = '2147483647';

/** The sheets of a section of the history that the owner sees. */
const sheetsOf = (page: Page, section: string): Locator =>
  page.getByRole('list', { name: section, exact: true }).getByRole('listitem');

/** The headings of the blocks of the sheet that the page shows. */
const blockHeadings = (page: Page): Locator =>
  page.getByRole('main').getByRole('heading', { level: 2 });

/** Opens the first of the sheets `lines` of the history, and checks what every sheet shows: its number, its player and, at its end, the standing notice. */
async function openFirst(page: Page, lines: Locator): Promise<void> {
  const link = lines.first().getByRole('link', { name: /^Sheet no\. \d+$/u });
  const number = await link.innerText();
  await link.click();

  await expect(page).toHaveURL(/\/alerts\/\d+$/u);
  await expect(page.getByRole('heading', { level: 1, name: 'Alert sheet' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: number, exact: true })).toBeVisible();
  await expect(page.getByRole('main').getByRole('link', { name: ANSEL })).toBeVisible();
  await expect(page.getByText(STANDING_NOTICE, { exact: true })).toBeVisible();
  const text = await page.getByRole('main').innerText();
  expect(text.trimEnd().endsWith(STANDING_NOTICE)).toBe(true);
  assertNoBettingWords(text);
}

// This journey only reads, and asserts only sheets of its world, found by what they show: other
// journeys add sheets to the same history.
test.describe('an alert sheet', () => {
  test('[IHM-34] [ALE-17] [ALE-18] [ALE-27] reads an open, a closed and a late sheet from top to bottom, with nothing to open', async ({
    page,
  }) => {
    const seeded = await page.request.post('/api/test/seed', { data: { scenarios: SCENARIOS } });
    expect(seeded.ok()).toBe(true);
    await page.goto('/alerts');
    await page.getByRole('combobox', { name: 'Player' }).selectOption({ label: ANSEL });
    await page.getByRole('button', { name: 'Show the alert sheets' }).click();
    await expect(page).toHaveURL(/[?&]player=[0-9a-f-]{36}/u);
    const history = page.url();
    const lateMark = page.getByText('Late', { exact: true });

    await openFirst(
      page,
      sheetsOf(page, 'Open')
        .filter({ hasText: 'Media storm' })
        .filter({ hasText: 'possible, increase' })
        .filter({ has: page.getByText('Expected game', { exact: true }) })
        .filter({ hasNot: lateMark }),
    );
    await expect(blockHeadings(page)).toHaveText([
      /^Sheet no\. \d+$/u,
      'Sensitivity to this type',
      'Expected game',
      'Caveats',
    ]);
    await expect(page.getByText('possible, increase', { exact: true })).toBeVisible();
    await expect(page.getByText('Open', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Late', exact: true })).toHaveCount(0);

    await page.goto(history);
    await openFirst(page, sheetsOf(page, 'Closed').filter({ hasText: 'Confirmed' }));
    await expect(page.getByText('Closed', { exact: true })).toBeVisible();
    await expect(blockHeadings(page).last()).toHaveText('Outcome');
    await expect(page.getByText('Confirmed', { exact: true })).toBeVisible();
    await expect(page.getByText('+0.50', { exact: true })).toBeVisible();

    await page.goto(history);
    await openFirst(page, sheetsOf(page, 'Open').filter({ has: lateMark }));
    await expect(page.getByRole('button', { name: 'Late', exact: true })).toBeVisible();
  });

  test('[CL-IHM-19] shows the page of a missing item for a number that no sheet has and for an address that names none', async ({
    page,
  }) => {
    for (const segment of [NO_SHEET_NUMBER, 'abc']) {
      await page.goto(`/alerts/${segment}`);

      await expect(page.getByRole('heading', { level: 1 })).toHaveText(NO_LONGER_EXISTS);
    }
  });
});
