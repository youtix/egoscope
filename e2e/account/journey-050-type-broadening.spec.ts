// The broadening of a validated sheet, which proposes a supplement to every profiled player
// whose backtest does not cover the type any more, those of other journeys included, so this
// one finds its own player by name. It runs after every journey of a lower number; it logs in
// with the password that the access journeys leave and changes nothing of the account: it
// leaves the type of its own instance at version 2, and a supplement to do for its own player.
import { expect, test } from '../fixtures/test';
import { logInAsOwner } from './account-state';

const ACCEPT = 'Accept the supplement';

test.describe('the broadening of a validated sheet', () => {
  test('[CA-TAX-13] [TAX-24] [BKT-05] broadens a type, then accepts the supplement proposed to its profiled player from the line that warns of the incomplete profile', async ({
    page,
    instance,
  }) => {
    const { eventType, player } = await instance.seed('own-type-to-modify');
    await logInAsOwner(page);

    await page.goto(`/types/${eventType.id}/edit`);
    await page
      .getByRole('textbox', { name: /^Definition/u })
      .fill('A player leaves a practice, open to the press or not, before its end.');
    await page.getByRole('button', { name: 'Qualify the change' }).click();
    await expect(page.getByRole('radio', { name: 'Substantive change' })).toBeChecked();
    await page.getByRole('radio', { name: 'Broadens the type' }).check();
    await page
      .getByRole('textbox', { name: /^Reason for the change/u })
      .fill('Practices open to the press count too.');
    await page.getByRole('button', { name: 'Save the change' }).click();

    await expect(page.getByText('Substantive change saved as version 2.')).toBeVisible();
    const line = page.getByRole('listitem').filter({ hasText: player.name });
    await expect(line.getByText('Incomplete profile')).toBeVisible();
    await line.getByRole('button', { name: ACCEPT }).click();

    await expect(line.getByText('Supplement accepted')).toBeVisible();
    await expect(line.getByRole('link', { name: /^REQ-/u })).toBeVisible();
    await expect(line.getByRole('button', { name: ACCEPT })).toHaveCount(0);
  });
});
