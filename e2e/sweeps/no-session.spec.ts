import { expect, test } from '../fixtures/sweep-test';
import { LOT_1_ROUTES } from './routes';

test.describe('without a session', () => {
  test.use({ signedIn: false });

  for (const { address: path } of LOT_1_ROUTES) {
    test(`[IHM-16] [IHM-10] sends ${path} to the login page without a session, to come back to it`, async ({
      page,
    }) => {
      await page.goto(path);

      await expect(page).toHaveURL(`/log-in?${new URLSearchParams({ next: path }).toString()}`);
    });
  }
});
