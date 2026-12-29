// Stand-in, replaced by PT-lot1-journey-player: the player is seeded, already mapped to the
// statistics source, and not added through the form of the app.
import { expect } from '../fixtures/test';

import type { Page } from '@playwright/test';

const SCENARIO = 'player-without-backtest';
// The invented player that the scenario writes: active, without any backtest.
const PLAYER = 'Corwin Ashgrove';

/** Seeds a player, opens that player's page from the list of the players, and gives their name. */
export async function addPlayer(page: Page): Promise<string> {
  const seeded = await page.request.post('/api/test/seed', { data: { scenarios: [SCENARIO] } });
  expect(seeded.ok()).toBe(true);

  await page.getByRole('navigation').getByRole('link', { name: 'Players', exact: true }).click();
  await expect(page).toHaveURL('/players');
  await page.getByRole('link', { name: PLAYER, exact: true }).click();

  await expect(page).toHaveURL(/\/players\/[0-9a-f-]{36}$/u);
  await expect(page.getByRole('heading', { level: 1, name: 'Player page' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: PLAYER, exact: true })).toBeVisible();
  return PLAYER;
}
