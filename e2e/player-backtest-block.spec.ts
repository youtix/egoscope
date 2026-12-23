import { expect, test } from './fixtures/test';

import type { Page } from '@playwright/test';

// The address of a request's screen, where an action of the block leads.
const REQUEST_SCREEN = /\/backtests\/\d+$/u;

/** The backtest block of the player page that `page` shows. */
const blockOf = (page: Page) => page.getByRole('region', { name: 'Backtest', exact: true });

// On this shared server, the journey reads and changes only the two players that its own
// instance seeded: one without a backtest, one profiled whose import left a gap.
test.describe('The backtest block of the player page', () => {
  test('[IHM-56] [BKT-01] [CA-BKT-03] [BKT-07] requests a backtest for a player without one, then opens that request instead of creating another', async ({
    page,
    instance,
  }) => {
    const { withoutBacktest } = await instance.seed('own-backtest-block');
    await page.goto(`/players/${withoutBacktest.id}`);
    const block = blockOf(page);

    await expect(block.getByRole('heading', { name: 'No backtest yet' })).toBeVisible();
    await expect(block.getByRole('radiogroup')).toHaveCount(0);
    await block.getByRole('button', { name: 'Request a backtest' }).click();

    await expect(page).toHaveURL(REQUEST_SCREEN);
    const created = page.url();

    await page.goto(`/players/${withoutBacktest.id}`);
    await expect(blockOf(page).getByRole('heading', { name: 'No backtest yet' })).toBeVisible();
    await blockOf(page).getByRole('button', { name: 'Request a backtest' }).click();

    await expect(page).toHaveURL(created);
  });

  test('[BKT-01] [BKT-10] [BKT-06] [CL-BKT-07] offers a profiled player "Fill gaps" by default, shows his coverage and accepts the supplement of his incomplete import', async ({
    page,
    instance,
  }) => {
    const { profiled, request } = await instance.seed('own-backtest-block');
    await page.goto(`/players/${profiled.id}`);
    const block = blockOf(page);
    const kind = block.getByRole('radiogroup', { name: 'Kind' });

    await expect(kind.getByRole('radio', { name: 'Fill gaps' })).toBeChecked();
    await expect(kind.getByRole('radio', { name: 'Redo' })).not.toBeChecked();
    await expect(
      block.getByText('From Tue 24 Oct 2023 to Mon 30 Jun 2025, sheet version 1'),
    ).toBeVisible();
    await expect(
      block.getByRole('region', { name: 'Import history' }).getByText(request.reference),
    ).toBeVisible();

    // Other journeys validate types of their own, which propose supplements to this player
    // too: the journey finds its proposal by its type's name and accepts that one alone.
    const accept = { name: 'Accept the supplement' };
    const proposal = block
      .getByRole('region', { name: 'Proposed supplements' })
      .getByRole('listitem')
      .filter({ hasText: /Media storm, uncovered from Tue 1 Jul 2025 to /u })
      .filter({ has: page.getByRole('button', accept) });
    await expect(proposal).toBeVisible();
    await proposal.getByRole('button', accept).click();

    await expect(page).toHaveURL(REQUEST_SCREEN);
    expect(page.url()).not.toMatch(new RegExp(`/backtests/${String(request.id)}$`, 'u'));
  });
});
