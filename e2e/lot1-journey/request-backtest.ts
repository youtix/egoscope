// The request of a backtest from the player's page, the copy of its prompt, and the way back to
// it after the owner has left the app for the research tool: the screen they left (IHM-41), and
// the banner of Home, which leads to the import of its result (IHM-40).
import { expect } from '../fixtures/test';

import type { Page } from '@playwright/test';

const REQUEST_PATH = /\/backtests\/(\d+)$/u;
// What the page of the request says once the copy is recorded on the server.
const COPY_RECORDED = /^prompt copied on /iu;

/** Opens the page of the active player named `player` from the list of the players. */
async function openPlayer(page: Page, player: string): Promise<void> {
  await page.getByRole('navigation').getByRole('link', { name: 'Players', exact: true }).click();
  await expect(page).toHaveURL('/players');
  await page.getByRole('link', { name: player, exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Player page' })).toBeVisible();
}

/** Copies the prompt of the request that `page` shows, whole, in one tap (IHM-39). */
async function copyPrompt(page: Page, player: string): Promise<void> {
  const prompt = page.getByRole('region', { name: 'Prompt' });
  await expect(prompt).toContainText(player);
  const shown = await prompt.textContent();
  await page.getByRole('button', { name: 'Copy prompt' }).click();

  await expect(page.getByRole('status').filter({ hasText: 'Prompt copied' })).toBeVisible();
  expect(await page.evaluate(async () => navigator.clipboard.readText())).toBe(shown);
  await expect(page.getByText(COPY_RECORDED)).toBeVisible();
}

/** Opens the app again at its own address, as from the icon of the phone: it shows `path` (IHM-41). */
async function comeBackTo(page: Page, path: string, player: string): Promise<void> {
  await page.goto('/');
  await expect(page).toHaveURL(path);
  await expect(page.getByRole('region', { name: 'Prompt' })).toContainText(player);
}

/** Follows the banner of Home, which names `player`, to the import of their result (IHM-40). */
async function followBanner(page: Page, player: string): Promise<void> {
  await page
    .getByRole('navigation')
    .getByRole('link', { name: /^Home\b/u })
    .click();
  await expect(page).toHaveURL('/');
  const banner = page.getByRole('status').filter({ hasText: /^Backtest in progress/u });
  await expect(banner).toContainText(player);
  await banner.getByRole('link', { name: 'Paste result' }).click();
}

/**
 * Requests a backtest of `player`, copies its prompt, leaves the app and comes back, then
 * follows the banner of Home to the import of its result. Gives the identifier of the request.
 */
export async function requestBacktest(page: Page, player: string): Promise<number> {
  await openPlayer(page, player);
  await page
    .getByRole('region', { name: 'Backtest', exact: true })
    .getByRole('button', { name: 'Request a backtest' })
    .click();
  await expect(page).toHaveURL(REQUEST_PATH);
  const path = new URL(page.url()).pathname;

  await copyPrompt(page, player);
  await comeBackTo(page, path, player);
  await followBanner(page, player);
  await expect(page).toHaveURL(`${path}/import`);
  return Number(REQUEST_PATH.exec(path)?.[1]);
}
