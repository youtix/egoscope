// The statistics update run by hand from the app status. A pass runs every task of the
// installation that is due, not only the one asked, and no instance isolates that. It runs
// after every journey of a lower number; it logs in with the password that the access
// journeys leave, and changes neither the account nor a setting. It asserts nothing of a task
// that it did not run, and no number of runs or of journal entries.
import { expect, test } from '../fixtures/test';
import { logInAsOwner } from './account-state';

import type { Locator, Page } from '@playwright/test';

// Two passes, each waited for on a screen that is opened again until it shows the end: four
// times Playwright's thirty seconds.
const TWO_PASSES_MS = 120_000;
const PURGE = 'Data purge';
const UPDATE = 'Schedule and statistics update';

/** The entry of `task` among the scheduled tasks. */
const entryOf = (page: Page, task: string): Locator =>
  page
    .getByRole('main')
    .getByRole('listitem')
    .filter({ has: page.getByRole('heading', { level: 3, name: task, exact: true }) });

/** The next run of the statistics update, the last fact of its entry. */
const nextUpdateOf = (page: Page): Locator => entryOf(page, UPDATE).getByRole('definition').last();

/** Opens the app status, and waits for it. */
async function openStatus(page: Page): Promise<void> {
  await page.goto('/status');
  await expect(page.getByRole('heading', { level: 1, name: 'App status' })).toBeVisible();
}

/** Asks for a run of `task`, and waits for the answer, which names it. */
async function runNow(page: Page, task: string): Promise<void> {
  await page.getByRole('combobox', { name: 'Task', exact: true }).selectOption({ label: task });
  await page.getByRole('button', { name: 'Run now' }).click();
  await expect(
    page
      .getByRole('status')
      .filter({ hasText: new RegExp(`^${task}(?:: run requested| is already running)`, 'u') }),
  ).toBeVisible();
}

/**
 * Runs `task` by hand, then opens the screen again until its run has ended. A pass that was
 * busy with other work leaves the run to the next call of the trigger, which this server does
 * not have: while the run still waits, a new press, which adds none, starts the pass.
 */
async function runToItsEnd(page: Page, task: string): Promise<void> {
  await runNow(page, task);
  const requested = entryOf(page, task).getByText(/^Waiting since /u);
  await expect(async () => {
    await openStatus(page);
    await expect(entryOf(page, task)).toBeVisible();
    if ((await requested.count()) > 0) {
      await runNow(page, task);
      await openStatus(page);
    }
    await expect(requested).toHaveCount(0, { timeout: 1000 });
    await expect(entryOf(page, task).getByText(/, started .+, ended /u)).toBeVisible({
      timeout: 1000,
    });
  }).toPass();
}

test.describe('a scheduled task run by hand', () => {
  test('[CA-IHM-23] [TRV-33] runs the statistics update by hand, keeps its next scheduled run, and finds the run marked on demand in the journal', async ({
    page,
  }) => {
    test.setTimeout(TWO_PASSES_MS);
    await logInAsOwner(page);
    await openStatus(page);
    // The pass of the purge also runs the scheduled update that was due, if any.
    await runToItsEnd(page, PURGE);
    const nextRun = await nextUpdateOf(page).innerText();

    await runToItsEnd(page, UPDATE);

    await expect(entryOf(page, UPDATE).getByText(/^On demand, started .+, ended /u)).toBeVisible();
    await expect(nextUpdateOf(page)).toHaveText(nextRun);

    await page.goto('/journal');
    await page.getByRole('combobox', { name: 'Category' }).selectOption({ label: 'Task' });
    await page.getByRole('button', { name: 'Show the entries' }).click();
    await expect(page).toHaveURL(/[?&]category=task_pass(?:&|$)/u);
    await expect(page.getByText(`The on-demand run of ${UPDATE} succeeded.`).first()).toBeVisible();
  });
});
