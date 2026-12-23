// The change of a calculation parameter, a setting of the whole installation: the "possible"
// signal-to-noise threshold. It runs after every journey of a lower number; it logs in with
// the password that the access journeys leave, and puts the threshold back to its default,
// whatever step fails.
import { expect, test } from '../fixtures/test';
import { logInAsOwner } from './account-state';

import type { Locator, Page } from '@playwright/test';

// The change, the way to it from a profile to the journal and the restore, on pages that the
// accessibility watch checks, the long parameters screen among them: three times Playwright's
// thirty seconds.
const CHANGE_JOURNEY_MS = 90_000;
// The scenario of the statistics and sensitivity world that writes a profiled player with
// cases of every status: Ansel Varga, whose media storms make a profile.
const EVERY_STATUS = 'player-with-cases-of-every-status';
const ANSEL = 'Ansel Varga';
const POSSIBLE = 'Verdict thresholds — signal-to-noise for "possible"';
const RESTORE = 'Restore default';
const CHANGED =
  'Verdict thresholds — signal-to-noise for "possible" changed from 2 times the expected noise to 2.5 times the expected noise.';
// A date as the owner reads it, in his zone.
const WRITTEN_DATE = /^\w+day \d{1,2} \w+ \d{4}, \d{2}:\d{2} [A-Za-z ]+ time$/u;

/** The item of the parameters screen that shows the "possible" threshold. */
function possibleThreshold(page: Page): Locator {
  return page
    .getByRole('listitem')
    .filter({ has: page.getByRole('heading', { level: 3, name: POSSIBLE, exact: true }) });
}

/** Opens the parameters screen, and waits for it. */
async function openParameters(page: Page): Promise<void> {
  await page.goto('/settings/parameters');
  await expect(page.getByRole('heading', { level: 1, name: 'Parameters' })).toBeVisible();
}

/** Restores the default of the threshold, behind its confirmation. */
async function restoreDefault(page: Page): Promise<void> {
  await possibleThreshold(page).getByRole('button', { name: RESTORE }).click();
  await page
    .getByRole('alertdialog', { name: `Restore the default of ${POSSIBLE}?` })
    .getByRole('button', { name: 'Restore and recalculate' })
    .click();
  await expect(
    possibleThreshold(page).getByText('Default restored: it applies from its next use.'),
  ).toBeVisible();
}

/** Puts the threshold back to its default, when a failed step left it changed. */
async function putBack(page: Page): Promise<void> {
  await openParameters(page);
  if (await possibleThreshold(page).getByRole('button', { name: RESTORE }).isEnabled()) {
    await restoreDefault(page);
  }
}

/** Opens the media storm profile of Ansel Varga from the Players screen, as the owner finds it. */
async function openAnselProfile(page: Page): Promise<void> {
  await page.goto('/players');
  await page.getByRole('combobox', { name: 'Status' }).selectOption({ label: 'Active' });
  await page.getByRole('searchbox', { name: 'Search by name' }).fill(ANSEL);
  await page.getByRole('button', { name: 'Show the players' }).click();
  // The search loads a new address: its list, not the one it leaves, holds the link to follow.
  await expect(page).toHaveURL(/[?&]q=Ansel\+Varga(?:&|$)/u);
  await page.getByRole('link', { name: ANSEL, exact: true }).click();
  await expect(page).toHaveURL(/\/players\/[0-9a-f-]{36}$/u);
  await expect(page.getByRole('heading', { level: 1, name: 'Player page' })).toBeVisible();
  await page.getByRole('link', { name: 'Open the profile of Media storm' }).click();
  await expect(page).toHaveURL(/\/players\/[0-9a-f-]{36}\/profiles\/media-storm$/u);
  await expect(page.getByRole('heading', { level: 1, name: 'Profile detail' })).toBeVisible();
}

test.describe('the change of a calculation parameter', () => {
  test.beforeEach(async ({ page }) => {
    await logInAsOwner(page);
  });

  test.afterEach(async ({ page }) => {
    await putBack(page);
  });

  test('[CA-IHM-17] [CA-TRV-11] [IHM-37] [TRV-41] changes the "possible" threshold once its recalculation is confirmed, and finds the change in the journal from a profile', async ({
    page,
  }) => {
    test.setTimeout(CHANGE_JOURNEY_MS);
    const seeded = await page.request.post('/api/test/seed', {
      data: { scenarios: [EVERY_STATUS] },
    });
    expect(seeded.ok()).toBe(true);
    await openParameters(page);
    const threshold = possibleThreshold(page);

    await threshold.getByRole('textbox', { name: POSSIBLE, exact: true }).fill('2.5');
    await threshold.getByRole('button', { name: 'Save the value' }).click();
    const confirmation = page.getByRole('alertdialog', {
      name: `Save the new value of ${POSSIBLE}?`,
    });
    await expect(confirmation).toContainText(
      'After this change, all profiles will be recalculated.',
    );
    await confirmation.getByRole('button', { name: 'Save and recalculate' }).click();

    await expect(threshold.getByText('Value saved: it applies from its next use.')).toBeVisible();
    await expect(threshold.getByRole('definition').nth(1)).toHaveText(
      '2.5 times the expected noise',
    );

    await openAnselProfile(page);
    const main = page.getByRole('main');
    await expect(main.getByText('Last parameter change').filter({ visible: true })).toBeVisible();
    await main.getByRole('link', { name: WRITTEN_DATE }).filter({ visible: true }).click();

    await expect(page).toHaveURL(/\/journal\?entry=\d+$/u);
    await expect(page.getByText(CHANGED)).toBeVisible();

    await openParameters(page);
    await restoreDefault(page);
    await expect(possibleThreshold(page).getByRole('definition').nth(1)).toHaveText(
      '2 times the expected noise',
    );
    await expect(possibleThreshold(page).getByRole('button', { name: RESTORE })).toBeDisabled();
  });
});
