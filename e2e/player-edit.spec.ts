import { assertNoBettingWords } from '@/lib/wording';

import { expect, test } from './fixtures/test';

import type { Page } from '@playwright/test';

// The first invented player of the shared world, whom the scenario `profiled-player` follows:
// a name of his that the edited player takes is shared with him (JOU-09).
const SHARED_NAME = 'Ansel Varga';
const SAVE = 'Save the identity';
const NO_CHANGE =
  'This birthday change adds 0 birthday events and 0 cases, and drops 0 events and 0 cases. Save the identity to apply it.';

/** The address of the edit screen of `playerId`. */
const editAddress = (playerId: string): string => `/players/${playerId}/edit`;

/** Opens the edit screen of `playerId`, and waits for its form. */
async function openEdit(page: Page, playerId: string): Promise<void> {
  await page.goto(editAddress(playerId));
  await expect(page.getByRole('heading', { level: 1, name: 'Edit identity' })).toBeVisible();
}

/** Opens the edit screen by its link on the player page, as the owner does, and waits for its form. */
async function openEditByLink(page: Page, playerId: string): Promise<void> {
  await page.getByRole('link', { name: 'Edit identity' }).click();
  await expect(page).toHaveURL(editAddress(playerId));
  await expect(page.getByRole('heading', { level: 1, name: 'Edit identity' })).toBeVisible();
}

/** The group of the name variant at `position`, counted from 1. */
const variantGroup = (page: Page, position: number) =>
  page.getByRole('group', { name: `Name variant ${String(position)}` });

/** The field "Text" of the name variant at `position`, counted from 1. */
const variantText = (page: Page, position: number) =>
  variantGroup(page, position).getByRole('textbox', { name: 'Text' });

/** Says that the text of the screen holds no betting word (VUE-07). */
async function expectNoBettingWords(page: Page): Promise<void> {
  const text = await page.getByRole('main').innerText();
  expect(() => {
    assertNoBettingWords(text);
  }).not.toThrow();
}

// The journey edits only a player of its own, the paused player of its instance: it
// reactivates no one and adds no player, so it counts nothing of the shared world.
test.describe('the edit-identity screen', () => {
  test.beforeEach(async ({ request }) => {
    const answer = await request.post('/api/test/seed', {
      data: { scenarios: ['profiled-player'] },
    });
    expect(answer.status(), 'The seed control refused the scenario').toBe(200);
  });

  test('[JOU-12] [CL-JOU-16] [JOU-09] [CA-JOU-06] renames a player of its own, enters his birthday after its preview, and adds a shared variant', async ({
    page,
    instance,
  }) => {
    const { player } = await instance.seed('own-profiled-player');
    const renamed = `${player.name} Jr`;
    await openEdit(page, player.id);

    await page.getByRole('textbox', { name: 'Name' }).fill(renamed);
    await page.getByRole('combobox', { name: 'Birthday' }).selectOption({ label: '14 March' });
    await page.getByRole('button', { name: SAVE }).click();

    await expect(page.getByText(NO_CHANGE)).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Name' })).toHaveValue(renamed);
    await expectNoBettingWords(page);
    await page.getByRole('button', { name: SAVE }).click();
    await expect(page).toHaveURL(`/players/${player.id}`);
    await expect(page.getByRole('definition').filter({ hasText: /^14 March$/ })).toBeVisible();

    // By the link, in the same document, where Next.js kept the screen as the save left it.
    await openEditByLink(page, player.id);
    await expect(page.getByRole('textbox', { name: 'Name' })).toHaveValue(renamed);
    await expect(variantText(page, 1)).toHaveValue(player.name);
    await expect(variantGroup(page, 1).getByRole('combobox', { name: 'Kind' })).toHaveValue(
      'spelling',
    );
    await expect(page.getByRole('combobox', { name: 'Birthday' })).toHaveValue('03-14');

    await page.getByRole('button', { name: 'Add a name variant' }).click();
    await variantText(page, 2).fill(SHARED_NAME);
    await page.getByRole('button', { name: SAVE }).click();

    await expect(page.getByText('Identity saved.')).toBeVisible();
    await expect(page.getByRole('link', { name: `Shared with ${SHARED_NAME}` })).toBeVisible();
    await expectNoBettingWords(page);
    await page.getByRole('link', { name: 'Open the player page' }).click();
    await expect(page).toHaveURL(`/players/${player.id}`);

    await openEditByLink(page, player.id);
    await expect(variantText(page, 2)).toHaveValue(SHARED_NAME);
    await expect(page.getByText('Identity saved.')).toBeHidden();
  });

  test('[JOU-12] [CL-IHM-18] shows the stored identity to the owner who comes back to the screen by Back after each save, and keeps the input he has not saved', async ({
    page,
    instance,
  }) => {
    const { player } = await instance.seed('own-profiled-player');
    const renamed = `${player.name} Jr`;
    const name = page.getByRole('textbox', { name: 'Name' });
    await page.goto(`/players/${player.id}`);
    await openEditByLink(page, player.id);
    await name.fill(renamed);
    await page.goBack();
    await expect(page).toHaveURL(`/players/${player.id}`);
    await page.goForward();
    await expect(name).toHaveValue(renamed);

    await page.getByRole('button', { name: SAVE }).click();
    await expect(page).toHaveURL(`/players/${player.id}`);
    await page.goBack();
    await expect(page).toHaveURL(editAddress(player.id));
    await expect(variantText(page, 1)).toHaveValue(player.name);
    await expect(name).toHaveValue(renamed);

    // The version shown is the stored one: the next save meets no change made elsewhere.
    await page.getByRole('button', { name: 'Add a name variant' }).click();
    await variantText(page, 2).fill(SHARED_NAME);
    await page.getByRole('button', { name: SAVE }).click();
    await expect(page.getByText('Identity saved.')).toBeVisible();
    await page.getByRole('link', { name: 'Open the player page' }).click();
    await expect(page).toHaveURL(`/players/${player.id}`);
    await page.goBack();
    await expect(page).toHaveURL(editAddress(player.id));
    await expect(variantText(page, 2)).toHaveValue(SHARED_NAME);
    await expect(name).toHaveValue(renamed);
  });
});
