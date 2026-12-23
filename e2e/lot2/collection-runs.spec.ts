import { expect, test } from '../fixtures/test';

// The scenario of the Lot 2 world whose two collection runs read a source that failed in
// both: it is applied once per server and left as it is, so the journey finds its runs
// through the filter, never through the seed's answer, and changes nothing.
const SCENARIO = 'collection-runs-with-a-failed-source';
const FAILED_SOURCE = 'Granite Ridge Gazette';
// The one article that the later run recorded, and one that only the earlier run did.
const LATER_ARTICLE = 'Coach praises the bench of Harbor City';
const EARLIER_ARTICLE = 'Harbor City edges the Lakeshore team in overtime';

test.describe('the collection journal', () => {
  test.beforeEach(async ({ request }) => {
    const answer = await request.post('/api/test/seed', { data: { scenarios: [SCENARIO] } });
    expect(answer.status(), 'The seed control refused the scenario').toBe(200);
  });

  test('[COL-49] [CA-COL-25] filters the journal on a source that failed, shows the failure in plain words and opens the articles of the run', async ({
    page,
  }) => {
    await page.goto('/collection/runs');
    await expect(page.getByRole('heading', { level: 1, name: 'Collection journal' })).toBeVisible();

    await page.getByRole('combobox', { name: 'Source' }).selectOption({ label: FAILED_SOURCE });
    await page.getByRole('button', { name: 'Show the runs' }).click();

    // Only this scenario's runs read its source: both entries, newest first, give its failure.
    const entries = page
      .getByRole('list', { name: 'Collection runs' })
      .getByRole('listitem')
      .filter({ has: page.getByRole('link', { name: /^Run of / }) });
    await expect(entries).toHaveCount(2);
    const shown = await entries.all();
    for (const entry of shown) {
      await expect(entry.getByText(FAILED_SOURCE, { exact: true }).first()).toBeVisible();
      await expect(entry.getByText('The feed could not be reached')).toBeVisible();
    }

    await entries
      .first()
      .getByRole('link', { name: /^Run of / })
      .click();

    await expect(page.getByRole('heading', { level: 1, name: 'Run detail' })).toBeVisible();
    await expect(page.getByRole('heading', { level: 3, name: FAILED_SOURCE })).toBeVisible();
    await expect(page.getByRole('link', { name: LATER_ARTICLE })).toHaveAttribute(
      'href',
      /^\/collection\/articles\/\d+$/u,
    );
    await expect(page.getByRole('link', { name: EARLIER_ARTICLE })).toHaveCount(0);
  });
});
