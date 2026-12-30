import { expect, test } from '../fixtures/test';

test.describe('The profiles and the journal on a first start', () => {
  // The reference data alone, without any profile. This spec changes nothing.
  test.beforeEach(async ({ request }) => {
    const answer = await request.post('/api/test/seed', { data: { scenarios: [] } });
    expect(answer.ok()).toBe(true);
  });

  test('[IHM-56] says why there is no profile and that a backtest brings the first one', async ({
    page,
  }) => {
    await page.goto('/profiles');

    await expect(page.getByRole('heading', { level: 2, name: 'No profile to show' })).toBeVisible();
    await expect(
      page.getByText(
        'A profile appears once a followed player has an event of a validated type: request a backtest from his page.',
      ),
    ).toBeVisible();
  });

  // The choice of the password, before any screen opens, is the first entry of the journal: no
  // signed-in owner sees it empty. The refused logins are a category that has none.
  test('[IHM-56] says why a category of the journal shows no entry, and how to see every entry', async ({
    page,
  }) => {
    await page.goto('/journal?category=login_refused');

    await expect(page.getByRole('heading', { level: 2, name: 'No entries to show' })).toBeVisible();
    await expect(
      page.getByText('No entry matches these filters: clear them to see every entry.'),
    ).toBeVisible();
    await expect(page.getByRole('link', { name: 'Clear the filters' })).toHaveAttribute(
      'href',
      '/journal',
    );
  });
});
