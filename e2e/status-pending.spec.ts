import { expect, test } from './fixtures/test';

// The journey reads its own request alone: the number of the requests, the progress of the
// statistics and the line of the daily update are states of the whole installation.

test.describe('the pending work of the app status', () => {
  test('[TRV-46] lists a request to do with its reference under "Pending work", and opens it', async ({
    page,
    instance,
  }) => {
    const { player, request } = await instance.seed('own-request-to-do');

    await page.goto('/status');
    const main = page.getByRole('main');
    await expect(main.getByRole('heading', { level: 2, name: 'Pending work' })).toBeVisible();
    const link = page.getByRole('link', { name: player.name, exact: true });
    const entry = main.getByRole('listitem').filter({ has: link });
    await expect(entry.getByText(request.reference, { exact: true })).toBeVisible();
    await entry.getByRole('link', { name: player.name, exact: true }).click();

    await expect(page).toHaveURL(new RegExp(`/backtests/${String(request.id)}$`, 'u'));
  });
});
