import { expect, test } from '../fixtures/test';

// The reason of the empty state, which recalls the selection criteria (IHM-54, JOU-01).
const NO_PLAYER_REASON =
  'You follow no player yet, so there is nothing to measure. Choose NBA players with talent and large, regular playing time, whom the English and French press cover widely.';

test.describe('Players on a first start', () => {
  // The reference data alone, without any followed player. This spec seeds no scenario
  // and changes nothing.
  test.beforeEach(async ({ request }) => {
    const answer = await request.post('/api/test/seed', { data: { scenarios: [] } });
    expect(answer.ok()).toBe(true);
  });

  test('[IHM-54] says why the list is empty, recalls the selection criteria and offers to add a player', async ({
    page,
  }) => {
    await page.goto('/players');

    await expect(page.getByRole('heading', { level: 1, name: 'Players' })).toBeVisible();
    await expect(
      page.getByRole('heading', { level: 2, name: 'No player followed yet' }),
    ).toBeVisible();
    await expect(page.getByText(NO_PLAYER_REASON)).toBeVisible();
    await expect(page.getByRole('link', { name: 'Add a player' })).toHaveAttribute(
      'href',
      '/players/new',
    );
    await expect(page.getByRole('search')).toHaveCount(0);
  });
});
