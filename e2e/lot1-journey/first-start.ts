// The first start of the app, before anything is written: the list of the players is empty, and
// Home invites the owner to add one. PT-lot1-journey-player goes on from that invitation, in
// add-player.ts.
import { expect } from '../fixtures/test';

import type { Page } from '@playwright/test';

const NO_PLAYER = 'No player followed yet';
const ADD_PLAYER = { name: 'Add a player' };
const ADD_PLAYER_PATH = '/players/new';

/** Loads the reference data alone, then reads the two screens that say no player is followed. */
export async function readFirstStart(page: Page): Promise<void> {
  const seeded = await page.request.post('/api/test/seed', { data: { scenarios: [] } });
  expect(seeded.ok()).toBe(true);

  await page.goto('/players');
  await expect(page.getByRole('heading', { level: 2, name: NO_PLAYER })).toBeVisible();
  await expect(page.getByRole('main').getByRole('listitem')).toHaveCount(0);
  await expect(page.getByRole('link', ADD_PLAYER)).toHaveAttribute('href', ADD_PLAYER_PATH);

  await page
    .getByRole('navigation')
    .getByRole('link', { name: /^Home\b/u })
    .click();
  await expect(page).toHaveURL('/');
  const toDo = page.getByRole('region', { name: 'Players', exact: true });
  await expect(toDo.getByText(NO_PLAYER)).toBeVisible();
  await expect(toDo.getByRole('link', ADD_PLAYER)).toHaveAttribute('href', ADD_PLAYER_PATH);
}
