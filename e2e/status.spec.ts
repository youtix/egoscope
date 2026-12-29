import { expect, test } from './fixtures/test';

import type { Page } from '@playwright/test';

// These journeys only read, on the shared server: they assert the shape of the screen and
// nothing of the whole installation, no count or list of its tasks or of its incidents, no
// result of a run and no status of the trigger or of a service.

/** Opens the app status from the More menu, as the owner does. */
async function openStatus(page: Page): Promise<void> {
  await page.goto('/more');
  await page.getByRole('link', { name: 'App status' }).click();
  await expect(page).toHaveURL(/\/status$/u);
  await expect(page.getByRole('heading', { level: 1, name: 'App status' })).toBeVisible();
}

test.describe('the app status', () => {
  test('[TRV-26] opens from the More menu, names the zone of its times and lists the scheduled tasks by their plain names', async ({
    page,
  }) => {
    await openStatus(page);

    const main = page.getByRole('main');
    await expect(main.getByText(/^Times in .+ time$/u)).toBeVisible();
    await expect(main.getByRole('heading', { level: 2, name: 'Scheduled tasks' })).toBeVisible();
    const purge = main
      .getByRole('listitem')
      .filter({ has: page.getByRole('heading', { level: 3, name: 'Data purge', exact: true }) });
    await expect(purge.getByText(/^Every day at \d{2}:\d{2}$/u)).toBeVisible();
    await expect(purge.getByRole('term').filter({ hasText: /^Next run$/u })).toBeVisible();
  });

  test('[TRV-46] shows the task trigger with the runtime cache and the next wake-up', async ({
    page,
  }) => {
    await openStatus(page);

    const main = page.getByRole('main');
    await expect(main.getByRole('heading', { level: 2, name: 'Task trigger' })).toBeVisible();
    await expect(main.getByRole('term').filter({ hasText: /^Runtime cache$/u })).toBeVisible();
    await expect(main.getByRole('term').filter({ hasText: /^Next wake-up$/u })).toBeVisible();
  });

  test('[TRV-46] lists the services, the database among them, with a status in words', async ({
    page,
  }) => {
    await openStatus(page);

    const main = page.getByRole('main');
    await expect(main.getByRole('heading', { level: 2, name: 'Services' })).toBeVisible();
    await expect(
      main
        .getByRole('listitem')
        .filter({ hasText: /^Database\s*(?:Normal|Degraded|Unavailable)$/u }),
    ).toBeVisible();
  });

  test('[TRV-45] shows the open incidents without a button that closes or hides one', async ({
    page,
  }) => {
    await openStatus(page);

    const main = page.getByRole('main');
    await expect(main.getByRole('heading', { level: 2, name: 'Open incidents' })).toBeVisible();
    await expect(main.getByRole('button', { name: /^(?:close|hide)/iu })).toHaveCount(0);
  });
});
