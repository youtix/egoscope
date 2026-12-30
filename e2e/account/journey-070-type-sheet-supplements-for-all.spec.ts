// The acceptance of all the supplements proposed for a validated type on its sheet. It creates a
// request for every profiled player of the server, which no instance isolates, so it runs on the
// account server, after every journey of a lower number; it logs in with the password that the
// access journeys leave and changes nothing of the account. It leaves the validated type of its
// own instance and a request to do for every profiled player: the journeys that seeded the
// others have ended, and a later one seeds players of its own. It asserts nothing of their
// lines, nor that the control is gone.
import { expect, test } from '../fixtures/test';
import { logInAsOwner } from './account-state';

const WAITS = 'Available once the current request is imported or canceled.';

test.describe('the supplements of a type, all at once on its sheet', () => {
  test('[BKT-05] [IHM-31] [IHM-17] accepts every supplement of a type from its sheet with one button, and shows the request of each player', async ({
    page,
    instance,
  }) => {
    const { type } = await instance.seed('own-type-to-withdraw');
    const { player } = await instance.seed('own-profiled-player');
    const { profiled } = await instance.seed('own-backtest-block');
    await logInAsOwner(page);

    await page.goto(`/types/${type.id}`);
    await page.getByRole('button', { name: 'Accept all the supplements' }).click();

    for (const { id, name } of [player, profiled]) {
      const line = page.getByRole('listitem').filter({ hasText: name });
      await expect(line.getByRole('link', { name: /^REQ-/u })).toHaveAttribute(
        'href',
        /^\/backtests\/\d+$/u,
      );
      await expect(line.getByRole('link', { name, exact: true })).toHaveAttribute(
        'href',
        `/players/${id}`,
      );
      await expect(line).toContainText(WAITS);
      await expect(line.getByRole('button')).toHaveCount(0);
    }
  });
});
