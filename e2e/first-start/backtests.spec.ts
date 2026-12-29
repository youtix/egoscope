import { expect, test } from '../fixtures/test';

// The reasons of the empty states, which say how a request is born (IHM-56): the first one by
// its start, which is enough to tell it from the others.
const NO_REQUEST_TO_DO_REASON = "A request is born when you ask for a backtest on a player's page";
const NO_REQUEST_IMPORTED_REASON = 'A request is imported once you paste its result on its screen.';
const NO_REQUEST_CANCELED_REASON =
  'A request is canceled from its screen, when you no longer need it.';

test.describe('Backtest requests on a first start', () => {
  // The reference data alone, without any request. This spec seeds no scenario and changes
  // nothing.
  test.beforeEach(async ({ request }) => {
    const answer = await request.post('/api/test/seed', { data: { scenarios: [] } });
    expect(answer.ok()).toBe(true);
  });

  test('[IHM-56] [IHM-26] says why no request is to do, how one is born, and offers to open the players', async ({
    page,
  }) => {
    await page.goto('/backtests');

    await expect(page.getByRole('heading', { level: 2, name: 'No request to do' })).toBeVisible();
    await expect(page.getByText(NO_REQUEST_TO_DO_REASON)).toBeVisible();
    await expect(page.getByRole('link', { name: 'Open the players' })).toHaveAttribute(
      'href',
      '/players',
    );
  });

  test('[IHM-56] [IHM-26] says why no request is imported nor canceled, and how each is born', async ({
    page,
  }) => {
    await page.goto('/backtests?status=imported');
    await expect(
      page.getByRole('heading', { level: 2, name: 'No request imported' }),
    ).toBeVisible();
    await expect(page.getByText(NO_REQUEST_IMPORTED_REASON)).toBeVisible();

    await page.goto('/backtests?status=canceled');
    await expect(
      page.getByRole('heading', { level: 2, name: 'No request canceled' }),
    ).toBeVisible();
    await expect(page.getByText(NO_REQUEST_CANCELED_REASON)).toBeVisible();
  });
});
