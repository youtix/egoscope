// The closing check of the account project: 999 is the highest number, which no journey takes,
// so it runs after every journey of e2e/account/.
import { expect, test } from '../fixtures/test';
import { logInAsOwner } from './account-state';

// The closing check, after every journey: the owner still logs in with the password that the
// access journeys chose, so the last journey left the account as it found it.
test.describe('the end of the account journeys', () => {
  test('finds the account as the access journeys left it', async ({ page }) => {
    await logInAsOwner(page);
    await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible();
  });
});
