// The supplements proposed for a validated type on its sheet. A validated research type is
// proposed to every profiled player of the server, which no instance isolates, so it runs on
// the account server; it logs in with the password that the access journeys leave and changes
// nothing of the account. It reads the line of its own player alone, and leaves the validated
// type of its own instance and a request to do for that player.
import { expect, test } from '../fixtures/test';
import { logInAsOwner } from './account-state';

const WAITS = 'Available once the current request is imported or canceled.';

test.describe('the supplements of a type, on its sheet', () => {
  test('[BKT-05] [IHM-31] [IHM-17] accepts from its sheet the supplement of a profiled player whose coverage lacks the type, and shows the request', async ({
    page,
    instance,
  }) => {
    const { type } = await instance.seed('own-type-to-withdraw');
    const { player } = await instance.seed('own-profiled-player');
    await logInAsOwner(page);

    await page.goto(`/types/${type.id}`);

    const line = page.getByRole('listitem').filter({ hasText: player.name });
    await line.getByRole('button', { name: 'Accept the supplement' }).click();

    await expect(line.getByRole('link', { name: /^REQ-/u })).toHaveAttribute(
      'href',
      /^\/backtests\/\d+$/u,
    );
    await expect(line.getByRole('link', { name: player.name, exact: true })).toHaveAttribute(
      'href',
      `/players/${player.id}`,
    );
    await expect(line).toContainText(WAITS);
    await expect(line.getByRole('button')).toHaveCount(0);
  });
});
