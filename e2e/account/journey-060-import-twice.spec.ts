// The journey of two imports saved from the same screen, without a reload between them, each of
// which declines events as sensitive data (IMP-37, CL-IMP-04). It runs in the account project
// because a declined event raises the withdrawn-events counter of the whole installation, and
// every device then drops a draft typed before the rise and sent after it (CL-DSN-22): on the
// shared server it would empty the paste area of another journey. The counter only grows, and
// nothing puts it back: a journey that reads it compares with a value that it read first.
//
// The server's clock stands in 2030 while the device dates its drafts with the real date, so
// nothing here reads a time.
import { pastedResult } from '../fixtures/pasted-result';
import { expect, test } from '../fixtures/test';
import { logInAsOwner } from './account-state';

import type { Page } from '@playwright/test';

const DECLINE = "Don't record — sensitive data";
const PARTIAL_IMPORT = /^1 refused event will be missing from the backtest/u;
const REFUSED_DATE = '2025-02-30';
const OTHER_REFUSED_DATE = '2025-02-31';

// A login and two whole imports, whose long previews the accessibility watch checks at each
// step: three times Playwright's thirty seconds.
const TWO_IMPORTS_MS = 90_000;

const pasteArea = (page: Page) => page.getByRole('textbox', { name: 'Pasted text' });
const preview = (page: Page) => page.getByRole('region', { name: 'Result of the check' });
const summary = (page: Page) => page.getByRole('region', { name: 'Summary' });
const importNumber = (page: Page) => summary(page).getByText(/^Import no\. \d/u);
const correctionMessage = (page: Page) =>
  summary(page).getByRole('region', { name: 'Correction message' });

/**
 * Pastes `text` and checks it, declines the events at `declined` of the `toAdd` that it would
 * add, updates the preview, then saves what is left.
 */
async function saveDeclining(
  page: Page,
  text: string,
  { toAdd, declined }: Readonly<{ toAdd: number; declined: readonly number[] }>,
): Promise<void> {
  await pasteArea(page).fill(text);
  await expect(page.getByText(/^Draft saved at /u)).toBeVisible();
  await page.getByRole('button', { name: 'Check', exact: true }).click();
  await expect(preview(page)).toBeFocused();

  await preview(page)
    .getByText(`To add: ${String(toAdd)} events`)
    .click();
  for (const position of declined) {
    const heading = page.getByRole('heading', { name: `Event ${String(position)}`, exact: true });
    const event = preview(page).getByRole('listitem').filter({ has: heading });
    await event.getByRole('checkbox', { name: DECLINE }).check();
  }
  await page.getByRole('button', { name: 'Update the preview' }).click();
  await expect(preview(page)).toContainText(
    new RegExp(String.raw`Not recorded: sensitive data${String(declined.length)}(?!\d)`, 'u'),
  );

  await page.getByRole('checkbox', { name: PARTIAL_IMPORT }).check();
  await page.getByRole('button', { name: 'Save accepted events' }).click();
}

test.describe('two imports of one request', () => {
  test('[CL-IMP-04] [IMP-37] saves twice from the same screen, each summary with its own correction message and its own count of events not recorded', async ({
    page,
    instance,
  }) => {
    test.setTimeout(TWO_IMPORTS_MS);
    await logInAsOwner(page);
    const seeded = await instance.seed('own-request-to-do');
    const text = pastedResult(seeded);
    await page.goto(`/backtests/${String(seeded.request.id)}/import`);

    await saveDeclining(page, text, { toAdd: 3, declined: [3, 4] });

    await expect(page).toHaveURL(/\/import\?import=\d+$/u);
    await expect(importNumber(page)).toBeVisible();
    await expect(summary(page)).toContainText(/Added1, of which/u);
    await expect(summary(page)).toContainText(/Not recorded: sensitive data2(?!\d)/u);
    await expect(correctionMessage(page)).toContainText(REFUSED_DATE);
    await expect(pasteArea(page)).toHaveValue('');
    const firstAddress = page.url();
    const firstNumber = await importNumber(page).innerText();

    // The first event is now a duplicate, by its date and its source, and the fourth is added.
    await saveDeclining(
      page,
      text.replace(REFUSED_DATE, () => OTHER_REFUSED_DATE),
      {
        toAdd: 2,
        declined: [3],
      },
    );

    await expect(page).not.toHaveURL(firstAddress);
    await expect(page).toHaveURL(/\/import\?import=\d+$/u);
    await expect(importNumber(page)).not.toHaveText(firstNumber);
    await expect(summary(page)).toContainText(/Added1, of which/u);
    await expect(summary(page)).toContainText(/Not recorded: sensitive data1(?!\d)/u);
    await expect(correctionMessage(page)).toContainText(OTHER_REFUSED_DATE);
    await expect(correctionMessage(page)).not.toContainText(REFUSED_DATE);
    await expect(pasteArea(page)).toHaveValue('');

    // Neither value has a row: a reload loses both (CL-IMP-04).
    await page.reload();

    await expect(summary(page)).toContainText(/Added1, of which/u);
    await expect(summary(page)).not.toContainText('Not recorded: sensitive data');
    await expect(correctionMessage(page)).toHaveCount(0);
  });
});
