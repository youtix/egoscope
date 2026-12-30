import { expect, test } from './fixtures/test';

import type { Page } from '@playwright/test';

// The journey runs on the shared server without a seed. It asserts exactly only what the
// environment of a hermetic server fixes: that server is no hosted deployment, so the host
// fails, and it has no BACKUP_ENCRYPTION_KEY, so the backup storage fails. The database, the
// runtime cache, the stats source and the trigger depend on the limits entered in the
// parameters and on the calls of the trigger, which are states of the whole installation (a
// database whose limits are not entered fails too): the journey only reads that each has a
// result. Each check writes a journal entry, whose number it does not assert either.
const HOST_VARIABLES =
  'The host does not give VERCEL_ENV, VERCEL_DEPLOYMENT_ID: turn on "Enable access to System Environment Variables" in the Vercel project settings, then deploy again.';
const BACKUP_KEY =
  'The key of the backups is missing: set BACKUP_ENCRYPTION_KEY to the key of your existing backups, or to a new one if you have none, then deploy again.';
const OFFLINE_REASON = 'Unavailable offline: connect to the internet to do this.';
// The check calls every service, so it is given longer than another action.
const CHECK_TIMEOUT_MS = 20_000;

// A result in words: "OK", or "Failed" with at least one sentence.
const ANY_RESULT: unknown = expect.stringMatching(/^(?:OK|Failed.+\.)$/u);
// The host and the backup storage can each fail for limits not entered besides.
const HOST_FAILED: unknown = expect.stringContaining(`Failed${HOST_VARIABLES}`);
const BACKUP_FAILED: unknown = expect.stringContaining(`Failed${BACKUP_KEY}`);
const ROWS = [
  ['Database', ANY_RESULT],
  ['Runtime cache', ANY_RESULT],
  ['Hosting', HOST_FAILED],
  ['Stats source', ANY_RESULT],
  ['Backup storage', BACKUP_FAILED],
  ['Task trigger', ANY_RESULT],
];

/** The rows of the check, from that of the database, a name that no other fact of the screen has. */
async function checkRows(page: Page): Promise<readonly (readonly [string, string | undefined])[]> {
  const main = page.getByRole('main');
  const terms = await main.getByRole('term').allTextContents();
  const results = await main.getByRole('definition').allTextContents();
  const rows = terms.map((term, index) => [term, results[index]] as const);
  const first = terms.indexOf('Database');
  return rows.slice(first, first + ROWS.length);
}

test.describe('the installation check of the app status', () => {
  test('[TRV-47] [IHM-70] [IHM-58] gives each service a result, with what to do when it failed, then waits for the network once offline', async ({
    page,
  }) => {
    await page.goto('/status');
    const main = page.getByRole('main');
    const button = main.getByRole('button', { name: 'Check installation' });

    await button.click();

    const date = main.getByText(/^Checked on \w{3} \d{1,2} \w{3} \d{4}, \d{2}:\d{2}$/u);
    await expect(date).toBeVisible({ timeout: CHECK_TIMEOUT_MS });
    await expect.poll(async () => checkRows(page)).toStrictEqual(ROWS);
    await expect(
      main.getByText(/^\d services failed the check: read what to do under each\.$/u),
    ).toBeVisible();

    await page.context().setOffline(true);

    await expect(button).toBeDisabled();
    await expect(button).toHaveAccessibleDescription(OFFLINE_REASON);
    await expect(date).toBeVisible();
  });
});
