import { pastedResult } from './fixtures/pasted-result';
import { expect, test } from './fixtures/test';

import type { Page } from '@playwright/test';

// No journey of this shared server declines an event as sensitive data: it would make every
// device drop its unsent drafts (CL-DSN-22). journey-060-import-twice.spec.ts does, on the
// server of the account journeys.
const PARTIAL_IMPORT = /^1 refused event will be missing from the backtest/u;
// The whole import, whose five screens the accessibility watch checks at each step, the long
// preview twice: twice Playwright's thirty seconds.
const WHOLE_IMPORT_MS = 60_000;
const NOT_KEPT = /^The app keeps no copy of the correction message/u;

test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

const requestPath = (requestId: number): string => `/backtests/${String(requestId)}`;

const pasteArea = (page: Page) => page.getByRole('textbox', { name: 'Pasted text' });
const preview = (page: Page) => page.getByRole('region', { name: 'Result of the check' });
const summary = (page: Page) => page.getByRole('region', { name: 'Summary' });

/** The status of the request, as its page and the head of the import screen write it. */
const statusOf = (page: Page, status: RegExp) =>
  page.getByRole('main').getByRole('definition').filter({ hasText: status });

/** Checks the pasted text, and waits for its preview, which takes the focus. */
async function checkText(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Check', exact: true }).click();
  await expect(preview(page)).toBeFocused();
}

/** Pastes `text`, waits until the device keeps it, and checks it. */
async function pasteAndCheck(page: Page, text: string): Promise<void> {
  await pasteArea(page).fill(text);
  await expect(page.getByText(/^Draft saved at /u)).toBeVisible();
  await checkText(page);
}

test.describe('the import of a research result', () => {
  test('[IMP-03] [IHM-28] [IHM-30] takes a result from its paste to its summary, and saves nothing before "Save"', async ({
    page,
    instance,
  }) => {
    test.setTimeout(WHOLE_IMPORT_MS);
    const seeded = await instance.seed('own-request-to-do');
    const { request, player } = seeded;
    const text = pastedResult(seeded);
    await page.goto(requestPath(request.id));
    await page.getByRole('link', { name: 'Paste result' }).click();
    await expect(page).toHaveURL(`${requestPath(request.id)}/import`);
    await expect(page.getByRole('heading', { level: 1, name: 'Import' })).toBeVisible();
    await expect(page.getByRole('link', { name: player.name })).toBeVisible();

    await pasteAndCheck(page, text);
    await expect(preview(page)).toContainText(/To add3, of which/u);
    await page.getByRole('link', { name: request.reference }).click();
    await expect(page).toHaveURL(requestPath(request.id));
    await expect(statusOf(page, /^To do$/u)).toBeVisible();

    // A new document, which holds nothing but what the device kept.
    await page.goto(`${requestPath(request.id)}/import`);
    await expect(pasteArea(page)).toHaveValue(text);
    await checkText(page);
    await page.getByRole('checkbox', { name: PARTIAL_IMPORT }).check();
    await page.getByRole('button', { name: 'Save accepted events' }).click();

    await expect(page).toHaveURL(/\/import\?import=\d+$/u);
    await expect(summary(page)).toContainText(/Import no\. \d/u);
    await expect(summary(page)).toContainText(/Added3, of which/u);
    await expect(summary(page).getByRole('heading', { name: 'Statistics' })).toBeVisible();
    await expect(statusOf(page, /^Imported$/u)).toBeVisible();
    await expect(pasteArea(page)).toHaveValue('');
    const copyMessage = summary(page).getByRole('button', { name: 'Copy the correction message' });
    await expect(copyMessage).toBeVisible();

    await page.reload();

    await expect(summary(page)).toContainText(/Added3, of which/u);
    await expect(summary(page).getByText(NOT_KEPT)).toBeVisible();
    await expect(copyMessage).toBeHidden();
  });

  test('[CA-IHM-08] [IHM-29] [IHM-43] says in plain English which event is wrong, holds the save back and copies a message for the AI', async ({
    page,
    instance,
  }) => {
    const seeded = await instance.seed('own-request-to-do');
    await page.goto(`${requestPath(seeded.request.id)}/import`);

    await pasteAndCheck(page, pastedResult(seeded));

    await preview(page).getByText('Refused: 1 event').click();
    await expect(
      preview(page).getByText(
        'Event 2 (media-storm, 2025-02-30): this date does not exist. Give the public date as YYYY-MM-DD.',
      ),
    ).toBeVisible();
    const save = page.getByRole('button', { name: 'Save accepted events' });
    await expect(save).toBeDisabled();
    await expect(save).toHaveAccessibleDescription('Check each box above to confirm, then save.');
    await page.getByRole('checkbox', { name: PARTIAL_IMPORT }).check();
    await expect(save).toBeEnabled();

    await page.getByRole('button', { name: 'Copy the correction message' }).click();

    await expect(
      page.getByRole('status').filter({ hasText: /^Correction message copied/u }),
    ).toBeVisible();
    const copied = await page.evaluate(async () => navigator.clipboard.readText());
    expect(copied).toContain(`Request reference: ${seeded.request.reference}.`);
    expect(copied).toContain(
      'Event 2 (media-storm, 2025-02-30) — public_date: this date does not exist. Give a date that exists, as YYYY-MM-DD.',
    );
  });
});
