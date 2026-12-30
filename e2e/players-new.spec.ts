import { assertNoBettingWords } from '@/lib/wording';

import { expect, test } from './fixtures/test';

import type { Page } from '@playwright/test';

const CANDIDATES = { name: 'Candidates in the stats source' };
const NO_CANDIDATE =
  'No player of the stats source has a name close to these: check the spelling, or add him now and confirm his identity later.';
const PLAYER_PAGE = /\/players\/[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/u;

/** Opens the screen, types the player's name, chooses the team and searches for the candidates. */
async function searchFor(page: Page, player: Readonly<{ name: string; team: string }>) {
  await page.goto('/players/new');
  await expect(page.getByRole('heading', { level: 1, name: 'Add a player' })).toBeVisible();
  await page.getByRole('textbox', { name: 'Name' }).fill(player.name);
  await page.getByRole('combobox', { name: 'Current team' }).selectOption({ label: player.team });
  await page.getByRole('button', { name: 'Find the candidates' }).click();
}

/** Says that the text of the screen holds no betting word (VUE-07). */
async function expectNoBettingWords(page: Page): Promise<void> {
  const text = await page.getByRole('main').innerText();
  expect(() => {
    assertNoBettingWords(text);
  }).not.toThrow();
}

/** Saves the player, whose page opens under `name`. */
async function save(page: Page, name: string): Promise<void> {
  await page.getByRole('button', { name: 'Add this player' }).click();
  await expect(page).toHaveURL(PLAYER_PAGE);
  await expect(page.getByRole('heading', { level: 2, name })).toBeVisible();
}

// Each test adds one active player of its own, two per device: the thirty places are shared
// with the other journeys, so none counts the players or reaches the maximum.
test.describe('the add-a-player screen', () => {
  test('[IHM-66] [JOU-10] [STA-03] adds a player with the identity confirmed among the candidates', async ({
    page,
    instance,
  }) => {
    const { identity, team } = await instance.seed('own-directory-identity');
    await searchFor(page, { name: identity.name, team: team.name });

    const line = `${identity.name}, ${team.name}, season ${identity.season}`;
    await page.getByRole('radiogroup', CANDIDATES).getByRole('radio', { name: line }).check();
    await expectNoBettingWords(page);
    await save(page, identity.name);

    await expect(page.getByText('Mapping to establish')).toHaveCount(0);
  });

  test('[IHM-66] [JOU-10] adds a player whom no candidate fits, with the mapping to establish', async ({
    page,
    instance,
  }) => {
    const { team } = await instance.seed('own-directory-identity');
    const name = `Quillon Varnstead ${instance.key}`;
    await searchFor(page, { name, team: team.name });

    await expect(page.getByText(NO_CANDIDATE)).toBeVisible();
    await expect(page.getByRole('radiogroup', CANDIDATES)).toHaveCount(0);
    await expectNoBettingWords(page);
    await save(page, name);

    await expect(
      page.getByRole('status').filter({ hasText: 'Mapping to establish' }),
    ).toBeVisible();
  });
});
