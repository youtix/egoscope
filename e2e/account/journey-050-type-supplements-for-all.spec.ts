// The acceptance of all the supplements of a type at once. The validation of a type proposes a
// supplement to every profiled player of the server, which no instance isolates, so it runs on
// the account server, after every journey of a lower number; it logs in with the password that
// the access journeys leave and changes nothing of the account. It leaves a validated type of
// its own instance and a request to do for every profiled player of the server: the journeys
// that seeded the others have ended, and a later one seeds players of its own. It asserts
// nothing of their lines, nor that the control is gone.
import { expect, test } from '../fixtures/test';
import { logInAsOwner } from './account-state';

const WAITS = 'Available once the current request is imported or canceled.';

test.describe('the supplements of a type, all at once', () => {
  test('[BKT-05] [IHM-17] accepts every supplement of a type just validated with one button, and shows the request of each player', async ({
    page,
    instance,
  }) => {
    const { player } = await instance.seed('own-profiled-player');
    const { profiled } = await instance.seed('own-backtest-block');
    const { research } = await instance.seed('own-types-to-validate');
    await logInAsOwner(page);

    await page.goto(`/types/${research.id}/validate`);
    const checklist = page.getByRole('group', { name: 'Clean and datable checklist' });
    await expect(checklist.getByRole('checkbox')).not.toHaveCount(0);
    const boxes = await checklist.getByRole('checkbox').all();
    for (const box of boxes) {
      await box.check();
    }
    await page.getByRole('button', { name: 'Validate this type' }).click();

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
