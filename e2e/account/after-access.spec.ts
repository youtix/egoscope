// The proof that a journey of the account project goes on from the account that the access
// journeys leave: journey-order.spec.ts runs it after them. It changes nothing of the account.
import { expect, test } from '../fixtures/test';
import { logInAsOwner } from './account-state';

/** Declares the journey that runs after the access journeys, in journey-order.spec.ts. */
export function afterAccess(): void {
  test.describe('after the access journeys', () => {
    test('logs in with the password that the access journeys leave, and seeds a per-caller scenario on the account server', async ({
      page,
      instance,
    }) => {
      const { player } = await instance.seed('own-profiled-player');

      await logInAsOwner(page);

      await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible();
      expect(player).toMatchObject({
        name: `Wystan Fairlow ${instance.key}`,
        status: 'paused',
      });
    });
  });
}
