import { expect, test } from './fixtures/test';

const SAVE = 'Save the proposal';
const SAVED = 'Proposal saved. It still has no version.';
const DEFINITION = 'A player and his coach argue in front of the bench during a game.';

test.describe('the edit screen of a proposal', () => {
  test('[TAX-01] [TAX-20] saves the edit of a proposal of its own, which the screen reads back', async ({
    page,
    instance,
  }) => {
    const { eventType } = await instance.seed('own-type-to-edit');

    await page.goto(`/types/${eventType.id}/edit`);
    await expect(page.getByRole('heading', { name: eventType.name })).toBeVisible();
    const definition = page.getByRole('textbox', { name: /^Definition/u });
    await expect(definition).toHaveValue(eventType.definition);
    await definition.fill(DEFINITION);
    await page.getByRole('checkbox', { name: 'Known in advance' }).check();
    await page.getByRole('button', { name: SAVE }).click();

    await expect(page.getByText(SAVED)).toBeVisible();
    await page.reload();
    await expect(page.getByRole('textbox', { name: /^Definition/u })).toHaveValue(DEFINITION);
    await expect(page.getByRole('checkbox', { name: 'Known in advance' })).toBeChecked();
  });

  test('[TAX-01] [IHM-56] refuses a blank name beside its field and in the summary, keeping the input', async ({
    page,
    instance,
  }) => {
    const { eventType } = await instance.seed('own-type-to-edit');

    await page.goto(`/types/${eventType.id}/edit`);
    const name = page.getByRole('textbox', { name: /^Name/u });
    await expect(name).toHaveValue(eventType.name);
    await name.fill('');
    await page.getByRole('textbox', { name: /^Definition/u }).fill(DEFINITION);
    await page.getByRole('button', { name: SAVE }).click();

    const summary = page.getByRole('alert');
    await expect(summary).toContainText('The proposal was not saved');
    await expect(summary).toContainText('Enter a name for the type.');
    await expect(name).toHaveAccessibleDescription('Enter a name for the type.');
    await expect(page.getByRole('textbox', { name: /^Definition/u })).toHaveValue(DEFINITION);
  });

  test('[CL-IHM-18] shows the sheet as another page saved it, keeps the input, and saves it again', async ({
    page,
    instance,
    accessibility,
  }) => {
    const { eventType } = await instance.seed('own-type-to-edit');
    const other = await page.context().newPage();
    await accessibility.watch(other);
    const address = `/types/${eventType.id}/edit`;
    const renamed = `${eventType.name}, renamed`;

    await page.goto(address);
    await expect(page.getByRole('heading', { name: eventType.name })).toBeVisible();
    await other.goto(address);
    await other.getByRole('textbox', { name: /^Name/u }).fill(renamed);
    await other.getByRole('button', { name: SAVE }).click();
    await expect(other.getByText(SAVED)).toBeVisible();
    await other.close();

    await page.getByRole('textbox', { name: /^Definition/u }).fill(DEFINITION);
    await page.getByRole('button', { name: SAVE }).click();

    await expect(page.getByRole('heading', { name: 'Changed elsewhere' })).toBeVisible();
    await expect(page.getByRole('definition').filter({ hasText: renamed })).toBeVisible();
    await expect(page.getByRole('textbox', { name: /^Definition/u })).toHaveValue(DEFINITION);
    await page.getByRole('button', { name: SAVE }).click();
    await expect(page.getByText(SAVED)).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Changed elsewhere' })).toHaveCount(0);
  });
});
