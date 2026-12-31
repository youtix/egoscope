// The classification queue on the app status screen while Lot 2 is active (TRV-46, DET-11).
import { expect, test } from '../fixtures/test';

test.describe('the app status', () => {
  test('[TRV-46] [DET-11] leads from the classification queue of the screen to the queue', async ({
    page,
  }) => {
    await page.goto('/status');

    // Other journeys fill the queue of this server: no count, no empty state and no planned
    // resumption is asserted here.
    await expect(
      page.getByRole('heading', { level: 2, name: 'Classification queue' }),
    ).toBeVisible();
    await page.getByRole('link', { name: 'Open the classification queue' }).click();

    await page.waitForURL('**/collection/queue');
    await expect(
      page.getByRole('heading', { level: 1, name: 'Classification queue' }),
    ).toBeVisible();
  });
});
