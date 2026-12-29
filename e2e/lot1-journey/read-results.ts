// The reading of a player's results, from the list of the players to one of the cases behind the
// verdict. PT-lot1-journey changes this file last, to read the journey's own player.
import { assertNoBettingWords } from '@/lib/wording';

import { expect } from '../fixtures/test';

import type { Locator, Page } from '@playwright/test';

// The status under which the list finds the player, and what the player's cases conclude.
const PLAYER_STATUS = 'Paused';
const VERDICT = 'possible, increase';
const PROFILE_CONFIDENCE = 'Low';

/** What to read: a player, the type of their profile and the number of its valid cases. */
type Results = Readonly<{ player: string; eventType: string; validCaseCount: number }>;

/** Opens the page of `player` from the list of the players, filtered by status. */
async function openPlayer(page: Page, player: string): Promise<void> {
  await page.getByRole('navigation').getByRole('link', { name: 'Players', exact: true }).click();
  await expect(page).toHaveURL('/players');
  await page.getByRole('combobox', { name: 'Status' }).selectOption({ label: PLAYER_STATUS });
  await page.getByRole('button', { name: 'Show the players' }).click();
  await expect(page).toHaveURL(/[?&]status=paused(?:&|$)/u);
  await page.getByRole('link', { name: player, exact: true }).click();

  await expect(page.getByRole('heading', { level: 1, name: 'Player page' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: player, exact: true })).toBeVisible();
}

/** The screen that `page` shows: the router keeps those it came from, hidden, beside it. */
const shownIn = (page: Page): Locator => page.getByRole('main').filter({ visible: true });

/** Goes from the page of the player to their profile of the type. */
async function openProfile(page: Page, eventType: string): Promise<void> {
  const link = page.getByRole('link', { name: `Open the profile of ${eventType}` });
  await expect(link).toBeVisible();
  assertNoBettingWords(await shownIn(page).innerText());

  await link.click();
  await expect(page).toHaveURL(/\/players\/[0-9a-f-]{36}\/profiles\/[\da-z-]+$/u);
  await expect(page.getByRole('heading', { level: 1, name: 'Profile detail' })).toBeVisible();
}

/** The links to the valid cases of the profile that `page` shows. */
const validCasesOf = (page: Page): Locator =>
  shownIn(page)
    .getByRole('region', { name: /^Valid cases/u })
    .getByRole('link', { name: 'Open the case' });

/** Reads the profile that `page` shows: its player, its verdict and the cases behind it. */
async function readProfile(page: Page, { player, validCaseCount }: Results): Promise<void> {
  const main = shownIn(page);
  const count = String(validCaseCount);
  await expect(main.getByRole('definition').filter({ hasText: player })).toBeVisible();
  const lines = main.getByRole('paragraph');
  // The player's own verdict comes first, before that of the general trend of the type.
  await expect(lines.filter({ hasText: /^Verdict/u }).first()).toContainText(VERDICT);
  await expect(lines.filter({ hasText: /^Profile confidence/u }).first()).toHaveText(
    new RegExp(`${PROFILE_CONFIDENCE}$`, 'u'),
  );
  await expect(
    lines.filter({ hasText: `${count} valid cases: ${count} historical` }),
  ).toBeVisible();
  await expect(validCasesOf(page)).toHaveCount(validCaseCount);
  assertNoBettingWords(await main.innerText());
}

/** Reads the page of the player, their profile of the type, and one of its valid cases. */
export async function readResults(page: Page, results: Results): Promise<void> {
  await openPlayer(page, results.player);
  await openProfile(page, results.eventType);
  await readProfile(page, results);

  await validCasesOf(page).first().click();
  await expect(page).toHaveURL(/\/cases\/\d+$/u);
  await expect(page.getByRole('heading', { level: 1, name: 'Case detail' })).toBeVisible();
  const summary = page.getByRole('region', { name: 'Case', exact: true });
  await expect(summary.getByRole('definition').filter({ hasText: /^Measured$/u })).toBeVisible();
}
