import { assertNoBettingWords, definition } from '@/lib/wording';

import { expect, test } from '../fixtures/test';

import type { Locator, Page } from '@playwright/test';

// The scenarios of the alerts world that this journey reads, as `alerts.spec.ts` does: an open
// sheet that expects a game, a closed sheet whose outcome confirmed its forecast, a late sheet
// and a canceled one, all of the profiled player, Ansel Varga.
const SCENARIOS = ['open-alert-sheet', 'closed-sheet-with-outcome', 'late-and-canceled-sheets'];
const ANSEL = 'Ansel Varga';
const STANDING_NOTICE =
  'This sheet describes past games. It does not predict the next game and is not a betting recommendation.';
// The events of the open sheet and of the canceled one, as their scenarios describe them.
const OPEN_EVENT = 'Every outlet covered the player after a heated press conference.';
const DISMISSED_EVENT = 'One outlet reported a rumor about the player that nobody confirmed.';
// The heading of the events with the definition that it opens (IHM-15).
const EVENT_HEADING = `Event${definition('event').text}`;
const NO_LONGER_EXISTS = 'This item no longer exists';
// The largest number of an `alert_sheets` row, which no sheet of this server has.
const NO_SHEET_NUMBER = '2147483647';

/** The sheets of a section of the history that the owner sees. */
const sheetsOf = (page: Page, section: string): Locator =>
  page.getByRole('list', { name: section, exact: true }).getByRole('listitem');

/** The headings of the blocks of the sheet that the page shows. */
const blockHeadings = (page: Page): Locator =>
  page.getByRole('main').getByRole('heading', { level: 2 });

/** The text `text` that the owner sees: the history that they come from stays in the document, hidden. */
const shownText = (page: Page, text: string): Locator =>
  page.getByText(text, { exact: true }).filter({ visible: true });

/** Opens the first of the sheets `lines` of the history, and checks what every sheet shows: its number, its player and, at its end, the standing notice. */
async function openFirst(page: Page, lines: Locator): Promise<void> {
  const link = lines.first().getByRole('link', { name: /^Sheet no\. \d+$/u });
  const number = await link.innerText();
  await link.click();

  await expect(page).toHaveURL(/\/alerts\/\d+$/u);
  await expect(page.getByRole('heading', { level: 1, name: 'Alert sheet' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: number, exact: true })).toBeVisible();
  await expect(page.getByRole('main').getByRole('link', { name: ANSEL })).toBeVisible();
  await expect(shownText(page, STANDING_NOTICE)).toBeVisible();
  const text = await page.getByRole('main').innerText();
  expect(text.trimEnd().endsWith(STANDING_NOTICE)).toBe(true);
  assertNoBettingWords(text);
}

// This journey only reads, and asserts only sheets of its world, found by what they show: other
// journeys add sheets to the same history.
test.describe('an alert sheet', () => {
  test('[IHM-34] [ALE-17] [ALE-18] [ALE-08] [ALE-22] reads an open, a closed, a late and a canceled sheet from top to bottom, with nothing to open', async ({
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
      EVENT_HEADING,
      'Sensitivity to this type',
      'Expected game',
      'Caveats',
    ]);
    await expect(shownText(page, 'possible, increase')).toBeVisible();
    await expect(shownText(page, 'Open')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Media storm', exact: true })).toBeVisible();
    await expect(shownText(page, OPEN_EVENT)).toBeVisible();
    await expect(shownText(page, 'Before tip-off')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Late', exact: true })).toHaveCount(0);

    await page.goto(history);
    await openFirst(page, sheetsOf(page, 'Closed').filter({ hasText: 'Confirmed' }));
    await expect(shownText(page, 'Closed')).toBeVisible();
    await expect(blockHeadings(page).last()).toHaveText('Outcome');
    await expect(shownText(page, 'Confirmed')).toBeVisible();
    await expect(shownText(page, '+0.50')).toBeVisible();

    await page.goto(history);
    await openFirst(page, sheetsOf(page, 'Open').filter({ has: lateMark }));
    await expect(page.getByRole('button', { name: 'Late', exact: true })).toBeVisible();

    await page.goto(history);
    await openFirst(page, sheetsOf(page, 'Canceled').filter({ hasText: 'All events dismissed' }));
    await expect(blockHeadings(page).nth(1)).toHaveText('Dismissed event');
    await expect(shownText(page, DISMISSED_EVENT)).toBeVisible();
    await expect(shownText(page, 'Not an event')).toBeVisible();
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
