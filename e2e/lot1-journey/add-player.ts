// The addition of a player, as the owner makes it: their identity confirmed in the statistics
// source, then their birthday, which the source gives only at its next daily update.
import { expect } from '../fixtures/test';
import { tickUntil } from '../fixtures/ticks';

import type { Page } from '@playwright/test';

// An invented player of the invented league, the one of that name: born on 26 October, a day on
// which their team plays in one of the covered seasons alone.
const PLAYER = 'Ansel Varga';
const TEAM = 'Harbor City Herons';
const CANDIDATE = `${PLAYER}, ${TEAM}, seasons 2024-25 to 2026-27`;
const BIRTHDAY = '26 October';

const PLAYER_PAGE = /\/players\/([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})$/u;
const SAVE_IDENTITY = 'Save the identity';
// What the first save of the birthday says: no type is validated yet, so no event is derived.
const BIRTHDAY_PREVIEW =
  'This birthday change adds 0 birthday events and 0 cases, and drops 0 events and 0 cases. Save the identity to apply it.';

/** The player that the owner added: their name, and their identifier in the address of their page. */
export type AddedPlayer = Readonly<{ name: string; id: string }>;

/** Opens the list of the players from the navigation bar. */
async function openPlayers(page: Page): Promise<void> {
  await page.getByRole('navigation').getByRole('link', { name: 'Players', exact: true }).click();
  await expect(page).toHaveURL('/players');
}

/** Searches the player from the invitation of the empty list, and chooses the one candidate. */
async function confirmIdentity(page: Page): Promise<void> {
  await openPlayers(page);
  await page.getByRole('link', { name: 'Add a player' }).click();
  await expect(page).toHaveURL('/players/new');
  await page.getByRole('textbox', { name: 'Name' }).fill(PLAYER);
  await page.getByRole('combobox', { name: 'Current team' }).selectOption({ label: TEAM });
  await page.getByRole('button', { name: 'Find the candidates' }).click();

  await expect(page.getByText('1 candidate found')).toBeVisible();
  await page
    .getByRole('radiogroup', { name: 'Candidates in the stats source' })
    .getByRole('radio', { name: CANDIDATE, exact: true })
    .check();
}

/** Reads the page of the player: active, in their team, with their identity established. */
async function readPlayerPage(page: Page): Promise<void> {
  await expect(page.getByRole('heading', { level: 1, name: 'Player page' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: PLAYER, exact: true })).toBeVisible();
  const facts = page.getByRole('definition');
  await expect(facts.filter({ hasText: /^Active$/u })).toBeVisible();
  await expect(facts.filter({ hasText: new RegExp(`^${TEAM}$`, 'u') })).toBeVisible();
  await expect(page.getByText('Mapping to establish')).toHaveCount(0);
}

/** Loads the page of the player again, and says whether their whole history is read. */
async function isHistoryRead(page: Page): Promise<boolean> {
  await page.reload();
  await expect(page.getByRole('heading', { level: 2, name: 'Statistics' })).toBeVisible();
  const terms = page.getByRole('term');
  const played = await terms.filter({ hasText: /^Games played$/u }).count();
  const awaited = await terms.filter({ hasText: /^Career fetch$/u }).count();
  return played === 1 && awaited === 0;
}

/** Enters the birthday on the edit screen: the first save says what it changes, the second saves. */
async function enterBirthday(page: Page, playerPath: string): Promise<void> {
  await page.getByRole('link', { name: 'Edit identity' }).click();
  await expect(page).toHaveURL(`${playerPath}/edit`);
  await page.getByRole('combobox', { name: 'Birthday' }).selectOption({ label: BIRTHDAY });
  await page.getByRole('button', { name: SAVE_IDENTITY }).click();
  await expect(page.getByText(BIRTHDAY_PREVIEW)).toBeVisible();
  await page.getByRole('button', { name: SAVE_IDENTITY }).click();

  await expect(page).toHaveURL(playerPath);
  const birthday = page
    .getByRole('definition')
    .filter({ hasText: new RegExp(`^${BIRTHDAY}$`, 'u') });
  await expect(birthday).toBeVisible();
}

/**
 * Adds a player with the identity found in the statistics source, records their birthday, and
 * finds them in the list of the players.
 */
export async function addPlayer(page: Page): Promise<AddedPlayer> {
  await confirmIdentity(page);
  await page.getByRole('button', { name: 'Add this player' }).click();
  await expect(page).toHaveURL(PLAYER_PAGE);
  const playerPath = new URL(page.url()).pathname;
  await readPlayerPage(page);

  // The read of their history may change the player, and a save made from an edit screen opened
  // before that change would be refused: the owner enters the birthday after it.
  await tickUntil(page.request, {
    name: 'The read of the history of the player',
    isDone: async () => isHistoryRead(page),
  });
  await enterBirthday(page, playerPath);

  await openPlayers(page);
  await expect(page.getByRole('link', { name: PLAYER, exact: true })).toHaveAttribute(
    'href',
    playerPath,
  );
  return { name: PLAYER, id: PLAYER_PAGE.exec(playerPath)?.[1] ?? '' };
}
