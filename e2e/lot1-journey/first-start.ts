// The first start of the app: nothing is written, then the scheduler reads the statistics
// source. Before that read and after it, the list of the players is empty, and Home invites the
// owner to add one: a full player directory follows nobody.
import { expect } from '../fixtures/test';
import { tickUntil } from '../fixtures/ticks';

import type { Page } from '@playwright/test';

const NO_PLAYER = 'No player followed yet';
const ADD_PLAYER = { name: 'Add a player' };
const ADD_PLAYER_PATH = '/players/new';
// What the form of the addition says while the statistics source is not read.
const TEAMS_NOT_READ =
  'The teams come from the stats source, whose first read has not finished yet.';
const DIRECTORY_NOT_READ =
  "The stats source's player directory is still loading. Candidates appear once it is ready.";
// A team of the invented league.
const TEAM = 'Harbor City Herons';

/** Reads the list of the players that `page` shows: empty, with the invitation to add one. */
async function readEmptyList(page: Page): Promise<void> {
  await expect(page.getByRole('heading', { level: 2, name: NO_PLAYER })).toBeVisible();
  await expect(page.getByRole('main').getByRole('listitem')).toHaveCount(0);
  await expect(page.getByRole('link', ADD_PLAYER)).toHaveAttribute('href', ADD_PLAYER_PATH);
}

/** Goes to Home, whose to-do list invites the owner to add a player. */
async function readInvitation(page: Page): Promise<void> {
  await page
    .getByRole('navigation')
    .getByRole('link', { name: /^Home\b/u })
    .click();
  await expect(page).toHaveURL('/');
  const toDo = page.getByRole('region', { name: 'Players', exact: true });
  await expect(toDo.getByText(NO_PLAYER)).toBeVisible();
  await expect(toDo.getByRole('link', ADD_PLAYER)).toHaveAttribute('href', ADD_PLAYER_PATH);
}

/** Loads the form of the addition again, and says whether it offers the teams and candidates. */
async function isSourceRead(page: Page): Promise<boolean> {
  await page.reload();
  const team = page.getByRole('combobox', { name: 'Current team' });
  await expect(team).toBeVisible();
  const offered = await team.getByRole('option', { name: TEAM, exact: true }).count();
  const awaited = await page
    .getByText(TEAMS_NOT_READ)
    .or(page.getByText(DIRECTORY_NOT_READ))
    .count();
  return offered === 1 && awaited === 0;
}

/**
 * Loads the reference data alone and reads the two screens that say no player is followed, then
 * lets the scheduler read the statistics source, and reads the same two screens again.
 */
export async function readFirstStart(page: Page): Promise<void> {
  const seeded = await page.request.post('/api/test/seed', { data: { scenarios: [] } });
  expect(seeded.ok()).toBe(true);
  await page.goto('/players');
  await readEmptyList(page);
  await readInvitation(page);

  await page.goto(ADD_PLAYER_PATH);
  await tickUntil(page.request, {
    name: 'The first read of the statistics source',
    isDone: async () => isSourceRead(page),
  });

  await page.getByRole('navigation').getByRole('link', { name: 'Players', exact: true }).click();
  await expect(page).toHaveURL('/players');
  await readEmptyList(page);
  await readInvitation(page);
}
