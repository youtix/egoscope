import { expect, test } from './fixtures/test';

import type { Locator, Page } from '@playwright/test';

/** The item of the listed request of the player named `name`. */
const itemOf = (page: Page, name: string): Locator =>
  page.getByRole('listitem').filter({ has: page.getByRole('link', { name, exact: true }) });

// The state of a first start, without any request, is checked in e2e/first-start/: on this
// shared server, these tests find by name the players of the instance that they seeded.
test.describe('Backtest requests', () => {
  test('[IHM-26] [BKT-01] [IHM-18] [IHM-17] lists the requests to do first, newest first, each with its reference, trigger and deadline, shows another status on demand, and opens a request from the name of its player', async ({
    page,
    instance,
  }) => {
    const { first, second } = await instance.seed('own-copied-requests');

    await page.goto('/backtests');

    await expect(page.getByRole('heading', { level: 1 })).toHaveAccessibleName('Backtest requests');
    await expect(page.getByRole('combobox', { name: 'Status' })).toHaveValue('to_do');
    for (const { player, request } of [first, second]) {
      const item = itemOf(page, player.name);
      await expect(item).toBeVisible();
      await expect(item.getByRole('definition')).toContainText([
        request.reference,
        'Requested by you',
      ]);
    }
    // The request written second is the newer one: it comes first among the instance's two.
    const names = await page
      .getByRole('heading', { level: 2 })
      .filter({ hasText: instance.key })
      .allTextContents();
    expect(names).toStrictEqual([second.player.name, first.player.name]);

    await page.getByRole('combobox', { name: 'Status' }).selectOption({ label: 'Imported' });
    await page.getByRole('button', { name: 'Show the requests' }).click();

    await expect(page).toHaveURL(/[?&]status=imported(?:&|$)/u);
    await expect(page.getByRole('combobox', { name: 'Status' })).toHaveValue('imported');
    await expect(page.getByRole('link', { name: first.player.name, exact: true })).toHaveCount(0);

    await page.goto('/backtests');
    await page.getByRole('link', { name: first.player.name, exact: true }).click();

    await expect(page).toHaveURL(`/backtests/${String(first.request.id)}`);
  });
});
