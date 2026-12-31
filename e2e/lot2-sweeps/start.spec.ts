// The server of the sweeps of Lot 2: it serves the screens of Lot 2, and nothing scheduled runs
// there, since it holds no secret of the tick. It asserts no empty state, which a sweep that
// seeds rows on this server would break.
import { TEST_CRON_SECRET } from '../fixtures/hermetic-server';
import { expect, test } from '../fixtures/sweep-test';

const UNAUTHORIZED = 401;

test.describe('the server of the Lot 2 sweeps', () => {
  test('[IHM-16] shows a Lot 2 screen, inside the Lot 2 navigation', async ({ page }) => {
    await page.goto('/alerts');

    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Alerts');
    // Signed in, the Home entry also carries the number of items to do (IHM-20).
    await expect(page.getByRole('navigation').getByRole('link')).toHaveText([
      /^Home\b/u,
      'Players',
      'Alerts',
      'Types',
      'More',
    ]);
  });

  test('[TRV-65] refuses every tick, even one with the secret of the servers that hold it', async ({
    request,
  }) => {
    const answer = await request.post('/api/tick', {
      headers: { authorization: `Bearer ${TEST_CRON_SECRET}` },
    });

    expect(answer.status()).toBe(UNAUTHORIZED);
  });
});
