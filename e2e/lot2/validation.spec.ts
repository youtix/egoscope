import { assertNoBettingWords } from '@/lib/wording';

import { expect, test } from '../fixtures/test';

import type { Locator, Page } from '@playwright/test';

// The scenarios that this journey reads and leaves as they are: a table with a case of the
// sixth player in every part and the archived row of the eighth, whom no other journey uses;
// the stored media-storm profile of the first player, a tracked media storm of his, which
// gives him that pair, and a late sheet of his.
const SCENARIOS = [
  'validation-table',
  'player-with-cases-of-every-status',
  'closed-sheet-with-outcome',
  'late-and-canceled-sheets',
];
const QUILL = { id: '0f6c2a4e-8b1d-4c3f-9a7e-5d2b1c0e9f06', name: 'Teodor Quill' };
const VARGA = { id: '0f6c2a4e-8b1d-4c3f-9a7e-5d2b1c0e9f01', name: 'Ansel Varga' };
const HELLER = 'Bram Heller';
const STORM = 'Media storm';
const ONE_CASE = 'too few tracked cases to conclude (1 of 10)';

/** Chooses `player` in the filter, applies it and waits for its address, as the owner does. */
async function filterBy(page: Page, player: typeof QUILL): Promise<void> {
  await page.getByRole('combobox', { name: 'Player' }).selectOption({ label: player.name });
  await page.getByRole('button', { name: 'Show the rows' }).click();
  await expect(page).toHaveURL(new RegExp(`[?&]player=${player.id}(?:&|$)`, 'u'));
  await expect(page.getByText(new RegExp(`^Filtered by ${player.name}: `, 'u'))).toBeVisible();
}

/** Opens the row named `name` among the rows that are not archived, and gives its block. */
async function openRow(page: Page, name: string): Promise<Locator> {
  const summary = page.getByText(new RegExp(`^${name}, assessment: `, 'u'));
  const block = page
    .getByRole('region', { name: 'Current rows' })
    .getByRole('listitem')
    .filter({ has: summary });
  await block.getByText(new RegExp(`^${name}, assessment: `, 'u')).click();
  await expect(block.getByRole('heading', { level: 3, name: 'Counted apart' })).toBeVisible();
  return block;
}

/** The values of the facts of the region of `container` named `name`, the first of that name, in their order. */
const factsOf = (container: Locator, name: string): Locator =>
  container.getByRole('region', { name, exact: true }).first().getByRole('definition');

// The table is a state of the whole installation: this journey reads only the rows of its
// players, and of the first one, whom other scenarios change, the links alone.
test.describe('the validation table', () => {
  test.beforeEach(async ({ request }) => {
    const answer = await request.post('/api/test/seed', { data: { scenarios: SCENARIOS } });
    expect(answer.status(), 'The seed control refused the scenarios').toBe(200);
  });

  test('[IHM-35] [SUI-28] [DSN-29] [CL-SUI-11] filters the table by player, opens his rows and reads the figures of each part, and keeps a withdrawn player apart', async ({
    page,
  }) => {
    await page.goto('/validation');
    const main = page.getByRole('main');
    await expect(page.getByRole('heading', { level: 1, name: 'Validation table' })).toBeVisible();
    await expect(main.getByText('Withdrawn events', { exact: true })).toBeVisible();
    const rules = main.getByRole('region', { name: 'How to read this table' });
    await expect(rules.getByRole('listitem')).toHaveCount(3);
    await expect(
      main
        .getByRole('region', { name: 'Archived', exact: true })
        .getByText(`${HELLER}, assessment: ${ONE_CASE}`),
    ).toBeVisible();

    await filterBy(page, QUILL);
    await expect(rules.getByRole('listitem')).toHaveCount(3);

    const player = await openRow(page, QUILL.name);
    await expect(player.getByRole('link', { name: 'Player page' })).toBeVisible();
    const pair = await openRow(page, `${QUILL.name}, ${STORM}`);
    for (const row of [player, pair]) {
      await expect(row.getByText(ONE_CASE, { exact: true }).first()).toBeVisible();
      // Confirmed, refuted, neutral and without a forecast: his testing set, then his late part.
      await expect(factsOf(row, 'Category')).toHaveText([
        '1 of 1, 0.4 expected by chance',
        '0 of 1, 0.4 expected by chance',
        '0 of 1, 0.2 expected by chance',
        '0',
      ]);
      const late = row.getByRole('region', { name: 'Late forecast', exact: true });
      await expect(factsOf(late, 'Category')).toHaveText([
        '0 of 1, 0.4 expected by chance',
        '1 of 1, 0.4 expected by chance',
        '0 of 1, 0.2 expected by chance',
        '0',
      ]);
      // After the four of the late part, the cases recorded after tip-off.
      await expect(factsOf(row, 'Counted apart').nth(4)).toHaveText('1');
      // Left the counts, entered them, and measured game changed.
      await expect(factsOf(row, 'After tip-off')).toHaveText([/^1/u, /^1/u, /^1/u]);
    }
    // This pair has cases but no stored profile, so its row opens none.
    await expect(pair.getByRole('link')).toHaveCount(0);
    assertNoBettingWords(await main.innerText());
  });

  test('[IHM-35] leads from the row of a player to his late sheet, and from the row of a pair to its profile', async ({
    page,
  }) => {
    await page.goto('/validation');
    await filterBy(page, VARGA);

    const player = await openRow(page, VARGA.name);
    await expect(
      player
        .getByRole('region', { name: 'Late sheets' })
        .getByRole('link', { name: /^Sheet no\. \d/u })
        .first(),
    ).toHaveAttribute('href', /^\/alerts\/\d+$/u);
    const pair = await openRow(page, `${VARGA.name}, ${STORM}`);
    await pair.getByRole('link', { name: `Open the profile of ${STORM}` }).click();

    await expect(page).toHaveURL(new RegExp(`/players/${VARGA.id}/profiles/media-storm$`, 'u'));
    await expect(page.getByRole('heading', { level: 1, name: 'Profile detail' })).toBeVisible();
  });
});
