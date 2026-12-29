// The deletion of a withdrawn player's data, which grows the count of withdrawn events and
// records a full recalculation for the whole installation, and so runs on the account server.
// On each device, it withdraws then deletes the player of an `own-player-to-delete` instance of
// its own, and leaves the account and its clock as they are.
import { devices } from '@playwright/test';

import { expect, test } from '../fixtures/test';
import { logInAsOwner } from './account-state';

import type { Locator, Page } from '@playwright/test';

// A withdrawal and a deletion on pages that the accessibility watch checks: three times
// Playwright's thirty seconds.
const WITHDRAWAL_AND_DELETION_MS = 90_000;
// The account project runs on the desktop alone, so each test opens its device itself: the two
// of the other journeys, each in its theme (IHM-63).
const DEVICES = [
  { device: 'desktop', options: { ...devices['Desktop Chrome'], colorScheme: 'light' } },
  { device: 'phone', options: { ...devices['Pixel 7'], colorScheme: 'dark' } },
] as const;
const SCREEN = 'Delete player data';
const GONE = 'This item no longer exists';
const DELETED = "The player's data were deleted.";
const REFUSED =
  "This player's status is Paused. Withdraw him first: only the data of a withdrawn player can be deleted.";
const COUNTS = ['2 events', '2 cases', '2 requests'];
const LIMITS = [
  /^Backups keep his data until they rotate out, at most 56 days\./u,
  /^Exports you already downloaded keep his data/u,
  /^The deletion cannot be undone\./u,
];

/** The places where the owner sees `text`: the router keeps the pages they left, hidden, in the document. */
function shown(page: Page, text: string): Locator {
  return page.getByText(text).filter({ visible: true });
}

/** Withdraws the player `name` from their page, and waits for the status that it then shows. */
async function withdrawPlayer(page: Page, name: string): Promise<void> {
  await page.getByRole('button', { name: 'Withdraw', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: `Withdraw ${name}` });
  await dialog.getByRole('button', { name: 'Confirm the withdrawal' }).click();
  await expect(
    page.getByRole('listitem').filter({ hasText: 'changed from Paused to Withdrawn' }),
  ).toHaveCount(1);
  await expect(dialog).toBeHidden();
}

/** Expects what disappears with the player `name`, the limits, and the button that asks. */
async function expectDeletion(page: Page, name: string): Promise<void> {
  await expect(page.getByRole('definition').filter({ visible: true })).toHaveText([
    name,
    ...COUNTS,
  ]);
  for (const limit of LIMITS) {
    await expect(page.getByRole('listitem').filter({ hasText: limit })).toBeVisible();
  }
  await expect(page.getByRole('button', { name: SCREEN })).toBeEnabled();
}

/** Agrees to the first question, and gives the second one. */
async function agreeOnce(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: SCREEN }).click();
  const first = page.getByRole('alertdialog', { name: "Delete this player's data?" });
  await first.getByRole('button', { name: 'Continue the deletion' }).click();
  const second = page.getByRole('alertdialog', { name: 'Delete his data for good?' });
  await expect(second).toBeVisible();
  return second;
}

test.describe("the deletion of a player's data", () => {
  for (const { device, options } of DEVICES) {
    test(`[JOU-24] [CA-JOU-15] [CA-JOU-16] [CL-IHM-19] refuses to delete the data of a paused player, then, once they are withdrawn, shows what disappears, asks twice, tells the result, and neither address shows them again, on the ${device}`, async ({
      browser,
      baseURL,
      accessibility,
      instance,
    }) => {
      test.setTimeout(WITHDRAWAL_AND_DELETION_MS);
      const context = await browser.newContext({
        ...options,
        ...(baseURL !== undefined && { baseURL }),
      });
      const page = await context.newPage();
      await accessibility.watch(page);
      await logInAsOwner(page);
      const { player } = await instance.seed('own-player-to-delete');
      const playerPage = `/players/${player.id}`;
      const deletionScreen = `${playerPage}/delete`;

      await page.goto(deletionScreen);
      await expect(page.getByRole('heading', { level: 1, name: SCREEN })).toBeVisible();
      await expect(shown(page, REFUSED)).toBeVisible();
      await expect(page.getByRole('button', { name: SCREEN })).toHaveCount(0);

      await page.getByRole('link', { name: "Go to the player's page" }).click();
      await expect(page).toHaveURL(playerPage);
      await expect(page.getByRole('heading', { level: 2, name: player.name })).toBeVisible();
      await withdrawPlayer(page, player.name);
      await page.getByRole('link', { name: SCREEN }).click();
      await expect(page).toHaveURL(deletionScreen);

      await expectDeletion(page, player.name);
      const canceled = await agreeOnce(page);
      await canceled.getByRole('button', { name: 'Keep his data' }).click();
      await expect(canceled).toBeHidden();
      await expectDeletion(page, player.name);

      const confirmed = await agreeOnce(page);
      await confirmed.getByRole('button', { name: 'Delete the data for good' }).click();
      await expect(shown(page, DELETED)).toBeVisible();
      await expect(page).toHaveURL(deletionScreen);
      await expect(shown(page, player.name)).toHaveCount(0);

      await page.getByRole('link', { name: 'Go to the player list' }).click();
      await expect(page).toHaveURL('/players');
      await expect(page.getByRole('heading', { level: 1, name: 'Players' })).toBeVisible();

      for (const address of [playerPage, deletionScreen]) {
        await page.goto(address);
        await expect(page.getByRole('heading', { level: 1, name: GONE })).toBeVisible();
        await expect(shown(page, player.name)).toHaveCount(0);
      }
    });
  }
});
