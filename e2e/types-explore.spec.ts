import { expect, test } from './fixtures/test';

// The four steps of the round trip, in their order (IHM-31).
const HOW_TO = [
  'Copy the prompt.',
  'Paste it into your research AI and run the research.',
  'Copy the whole answer of the AI.',
  'Come back here and paste it below.',
];

// On this shared server the journeys only generate prompts, which store nothing, and read
// the paste area: the paste, the preview and the creation, which change the drafts that every
// device shares, run in the account project (e2e/account/journey-040-types-explore.spec.ts).
test.describe('Explore new types', () => {
  test('[IHM-31] [TAX-16] [IHM-39] starts at the choice of the mode and gives the general prompt with its how-to and its copy button', async ({
    page,
  }) => {
    await page.goto('/types/explore');

    await expect(page.getByRole('heading', { level: 1, name: /Explore new types/u })).toBeVisible();
    await expect(page.getByRole('radio', { name: 'General' })).toBeChecked();
    await page.getByRole('button', { name: 'Generate the prompt' }).click();

    await expect(page.getByRole('region', { name: 'Prompt' })).toContainText(
      'egoscope-exploration',
    );
    await expect(page.getByRole('button', { name: 'Copy the prompt' })).toBeVisible();
    for (const step of HOW_TO) {
      await expect(page.getByText(step, { exact: true })).toBeVisible();
    }
    await expect(page.getByRole('textbox', { name: 'Pasted text' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Check the response' })).toBeVisible();
  });

  test('[TAX-16] refuses a targeted exploration of a blank idea, then writes the prompt of the idea', async ({
    page,
  }) => {
    await page.goto('/types/explore');

    await page.getByRole('radio', { name: 'Targeted' }).click();
    await page.getByRole('button', { name: 'Generate the prompt' }).click();
    await expect(
      page.getByText('Describe your idea in one sentence, or choose a proposal to deepen.').first(),
    ).toBeVisible();
    await expect(page.getByRole('region', { name: 'Prompt' })).toHaveCount(0);
    await page
      .getByRole('textbox', { name: /Idea, in one sentence/u })
      .fill('A player is fined for criticizing the referees.');
    await page.getByRole('button', { name: 'Generate the prompt' }).click();

    await expect(page.getByRole('region', { name: 'Prompt' })).toContainText(
      'A player is fined for criticizing the referees.',
    );
  });
});
