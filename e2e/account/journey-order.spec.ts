// The one file of the account project (playwright.config.ts): it runs the journeys of
// e2e/account/ one after another, in the order of their calls below, each going on from the
// account that the one before left. A new journey joins at the end of the calls: its import,
// its call, and its name at the end of ACCOUNT_JOURNEYS in scripts/journey-order.ts, whose
// test pins this list.
import { expect, test } from '../fixtures/test';
import { accessJourneys } from './access-journeys.spec';
import { logInAsOwner } from './account-state';
import { afterAccess } from './after-access.spec';
import { settingsAccount } from './settings-account.spec';
import { settingsDisplay } from './settings-display.spec';

// The access journeys first: they choose the password that every later journey logs in with.
accessJourneys();
afterAccess();
settingsDisplay();
settingsAccount();

// The closing check, after every journey: the owner still logs in with the password that the
// access journeys chose, so the last journey left the account as it found it.
test.describe('the end of the account journeys', () => {
  test('finds the account as the access journeys left it', async ({ page }) => {
    await logInAsOwner(page);
    await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible();
  });
});
