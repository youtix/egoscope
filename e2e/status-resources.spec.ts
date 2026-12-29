import { expect, test } from './fixtures/test';

// The journey only reads, on the shared server. The limits are settings of the whole
// installation, so it asserts no limit, no use of one, no warning and no link that depends on
// them: the tests of the two sections prove those on databases of their own.

test.describe('the quotas and the storage of the app status', () => {
  test('[TRV-46] [TRV-07] shows the quotas, and the storage with the volume of the database in megabytes', async ({
    page,
  }) => {
    await page.goto('/status');

    const main = page.getByRole('main');
    await expect(main.getByRole('heading', { level: 2, name: 'Quotas' })).toBeVisible();
    await expect(main.getByRole('heading', { level: 2, name: 'Storage' })).toBeVisible();
    await expect(main.getByRole('term').filter({ hasText: /^Database volume$/u })).toBeVisible();
    await expect(main.getByText(/^\d[\d,]*(?:\.\d+)? MB (?:of|used)/u)).toBeVisible();
  });
});
