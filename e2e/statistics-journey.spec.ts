import { assertNoBettingWords } from '@/lib/wording';

import { expect, test } from './fixtures/test';

import type { Page } from '@playwright/test';

// The per-caller scenario of a paused player whose five valid cases of a type of his own
// give the profile "possible", an increase: one case fewer leaves it inconclusive.
const OWN_CASES = 'own-player-with-cases';

/** Opens the profile of the type named `type` of the paused player `player` from the Players screen, as the owner finds it. */
async function openTheProfile(page: Page, player: string, type: string): Promise<void> {
  await page.goto('/players');
  await page.getByRole('combobox', { name: 'Status' }).selectOption({ label: 'Paused' });
  await page.getByRole('searchbox', { name: 'Search by name' }).fill(player);
  await page.getByRole('button', { name: 'Show the players' }).click();
  // The filtered list is a new address: its link, not the one of the list before it.
  await expect(page).toHaveURL(/[?&]q=Alaric\+Penhale\+/u);
  await page.getByRole('link', { name: player, exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Player page' })).toBeVisible();
  await page.getByRole('link', { name: `Open the profile of ${type}` }).click();
  await expect(page).toHaveURL(/\/players\/[0-9a-f-]{36}\/profiles\/own-cases-[0-9a-f]{10}$/u);
  await expect(page.getByRole('heading', { level: 1, name: 'Profile detail' })).toBeVisible();
}

test.describe('the statistics journey', () => {
  test('[CA-SEN-10] [IHM-25] [SEN-17] [SEN-37] goes from a player to a case of his profile, excludes it with its reason, and finds the profile recalculated with the decision in its verdict history', async ({
    page,
    instance,
  }) => {
    const { player, eventType } = await instance.seed(OWN_CASES);
    await openTheProfile(page, player.name, eventType.name);
    const profile = page.url();

    // The router keeps the pages it came from, hidden, beside the one shown.
    const main = page.getByRole('main').filter({ visible: true });
    const group = (name: string, count: number) =>
      main.getByRole('heading', {
        level: 3,
        name: new RegExp(String.raw`^${name}\s?${String(count)}$`, 'u'),
      });
    await expect(group('Valid cases', 5)).toBeVisible();
    await expect(group('Excluded cases', 0)).toBeVisible();
    await expect(main.getByRole('list', { name: 'Verdict history' })).toHaveCount(0);

    await main.getByRole('link', { name: 'Open the case' }).first().click();
    await expect(page).toHaveURL(/\/cases\/\d+$/u);
    await expect(page.getByRole('heading', { level: 1, name: 'Case detail' })).toBeVisible();

    // Without a reason, the exclusion is refused and the case stays as it is.
    const exclude = main.getByRole('button', { name: 'Exclude the case' });
    await exclude.click();
    await expect(main.getByRole('alert', { name: 'The case was not excluded' })).toContainText(
      'Choose a reason for the decision from the list.',
    );

    await main.getByRole('radio', { name: 'Other confounding factor' }).check();
    await main.getByRole('textbox', { name: 'Comment' }).fill('A family matter that week.');
    await exclude.click();
    await expect(main.getByText(/^Case excluded: your decision is recorded/u)).toBeVisible();
    // The form now offers the opposite decision, and the case keeps the trace of this one.
    await expect(main.getByRole('button', { name: 'Reinstate the case' })).toBeVisible();
    await expect(main.getByRole('region', { name: 'Manual decision', exact: true })).toContainText(
      'A family matter that week.',
    );
    assertNoBettingWords(await main.innerText());

    // The recalculation runs after the answer: the profile is read again until it is done.
    await expect(async () => {
      await page.goto(profile);
      await expect(group('Excluded cases', 1)).toBeVisible({ timeout: 2000 });
      await expect(group('Valid cases', 4)).toBeVisible({ timeout: 2000 });
    }).toPass();
    const history = main.getByRole('list', { name: 'Verdict history' });
    await expect(history.getByRole('listitem')).toHaveCount(1);
    const change = history.getByRole('definition');
    await expect(change.nth(0)).toHaveText('Before possible, increaseAfter inconclusive');
    await expect(change.nth(2)).toHaveText('Manual decision');

    await main
      .getByRole('region', { name: /^Excluded cases/u })
      .getByRole('link', { name: 'Open the case' })
      .click();
    await expect(page).toHaveURL(/\/cases\/\d+$/u);
    await expect(
      main
        .getByRole('definition')
        .filter({ hasText: /^Excluded \(doubtful case\)$/u })
        .first(),
    ).toBeVisible();
  });
});
