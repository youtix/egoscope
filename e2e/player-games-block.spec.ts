import { assertNoBettingWords } from '@/lib/wording';

import { expect, test } from './fixtures/test';

import type { Page } from '@playwright/test';

// The scenario of the shared world that writes an invented profiled player, Ansel Varga,
// with his statistics as a finished statistics update leaves them.
const PROFILED_PLAYER = 'profiled-player';
const ANSEL = 'Ansel Varga';
const OFFLINE_REASON = 'Unavailable offline: connect to the internet to do this.';

/** Opens the page of Ansel Varga from the Players screen, narrowed to him, as the owner finds him. */
async function openAnsel(page: Page): Promise<void> {
  await page.goto('/players');
  await page.getByRole('combobox', { name: 'Status' }).selectOption({ label: 'Active' });
  await page.getByRole('searchbox', { name: 'Search by name' }).fill(ANSEL);
  await page.getByRole('button', { name: 'Show the players' }).click();
  await expect(page).toHaveURL(/\/players\?.*Ansel/u);
  await page.getByRole('link', { name: ANSEL, exact: true }).click();
  await expect(page).toHaveURL(/\/players\/[0-9a-f-]{36}$/u);
  await expect(page.getByRole('heading', { level: 1, name: 'Player page' })).toBeVisible();
}

// This journey only reads: it asserts what the seeded world fixes, and never submits the
// refetch, which would queue reads of the stats source on the shared server. It asserts
// nothing that depends on the date, since the server's clock is the whole server's.
test.describe('the games block of the player page', () => {
  test('[STA-44] [IHM-58] shows his next game or why there is none, his statistics with the baseline of his season, and the refetch with his whole history checked', async ({
    page,
  }) => {
    const seeded = await page.request.post('/api/test/seed', {
      data: { scenarios: [PROFILED_PLAYER] },
    });
    expect(seeded.ok()).toBe(true);
    await openAnsel(page);

    const block = page.getByRole('main');
    await expect(block.getByRole('heading', { level: 2, name: 'Statistics' })).toBeVisible();
    // The next game is a game or the reason why there is none, whatever the server's date.
    await expect(block.getByRole('term').filter({ hasText: /^Next game$/u })).toBeVisible();
    // What his statistics are named, never a value: those that depend on the date move.
    await expect(block.getByRole('term').filter({ hasText: /^Games played$/u })).toBeVisible();
    await expect(block.getByRole('term').filter({ hasText: /^Last game played$/u })).toBeVisible();
    await expect(
      block
        .getByRole('term')
        .filter({ hasText: /^Baseline$/u })
        .first(),
    ).toBeVisible();
    const scopes = block.getByRole('radiogroup', { name: 'What to refetch' });
    await expect(scopes.getByRole('radio', { name: 'His whole history' })).toBeChecked();
    const submit = block.getByRole('button', { name: 'Refetch the statistics' });
    await expect(submit).toBeEnabled();
    assertNoBettingWords(await block.innerText());

    await page.context().setOffline(true);

    await expect(submit).toBeDisabled();
    await expect(submit).toHaveAccessibleDescription(OFFLINE_REASON);

    await page.context().setOffline(false);

    await expect(submit).toBeEnabled();
  });
});
