import { expect, test } from '../fixtures/test';

// The six entries of IHM-71, in order: the title of each, its address and the shape of its
// status line. Every line is a sum over the installation that other journeys of this shared
// server add to, so a line is checked by its shape, never by a number (X-1, X-2).
const ENTRIES = [
  {
    name: 'Press sources',
    address: '/collection/sources',
    line: /^(?:No press source is active, so detection cannot work: add one in the press sources\.|[\d,]+ sources? active, [\d,]+ down, [\d,]+ silent\.)$/u,
  },
  {
    name: 'Collection journal',
    address: '/collection/runs',
    line: /^(?:No collection run yet: .+|Last run on .+: (?:Succeeded|Failed|Interrupted|still running)\.)$/u,
  },
  {
    name: 'Classification queue',
    address: '/collection/queue',
    line: /^[\d,]+ articles? waiting for classification, [\d,]+ failed\.$/u,
  },
  {
    name: 'Not-relevant articles',
    address: '/collection/not-relevant',
    line: /^[\d,]+ articles? kept as not relevant\.$/u,
  },
  {
    name: 'Detection journal',
    address: '/collection/detection-journal',
    line: /^(?:No detection run yet: .+|Last run on .+: [\d,]+ events? created\.)$/u,
  },
  {
    name: 'Model instructions',
    address: '/collection/instructions',
    line: /^These instructions cannot be changed in the app: they change only with the app's versions\.$/u,
  },
] as const;
const FIXED_SENTENCE =
  "These instructions cannot be changed in the app: they change only with the app's versions.";
// A sentence of the instructions that no parameter writes.
const UNCHANGING_SENTENCE =
  'A fact that touches a whole team without personally targeting the player is not reported: team events are out of scope.';

test.describe('the collection and detection hub', () => {
  test('[IHM-71] gives the six entries, each with a written status line and a link that opens its screen', async ({
    page,
  }) => {
    await page.goto('/collection');

    await expect(
      page.getByRole('heading', { level: 1, name: 'Collection and detection' }),
    ).toBeVisible();
    const main = page.getByRole('main');
    const entries = main.getByRole('listitem');
    await expect(entries).toHaveCount(ENTRIES.length);
    for (const [index, { name, line }] of ENTRIES.entries()) {
      const entry = entries.nth(index);
      await expect(entry.getByRole('link', { name })).toBeVisible();
      await expect(entry.getByText(line)).toBeVisible();
    }

    for (const { name, address } of ENTRIES) {
      await main.getByRole('link', { name, exact: true }).click();

      await expect(page).toHaveURL(address);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();

      await page.goBack();
      await expect(page).toHaveURL('/collection');
    }
  });
});

test.describe('the model instructions', () => {
  test('[DET-23] [H-DET-03] [IHM-63] shows the version and the text of the instructions, read only, with the sentence that only the versions of the app change them', async ({
    page,
  }) => {
    await page.goto('/collection/instructions');

    await expect(page.getByRole('heading', { level: 1, name: 'Model instructions' })).toBeVisible();
    await expect(page.getByText('Instructions version')).toBeVisible();
    await expect(page.getByRole('definition')).toHaveText(/^\d+\.\d+$/u);
    await expect(page.getByText(FIXED_SENTENCE)).toBeVisible();
    await expect(
      page.getByRole('region', { name: 'Instructions given to the model' }),
    ).toContainText(UNCHANGING_SENTENCE);
    const main = page.getByRole('main');
    await expect(main.getByRole('textbox')).toHaveCount(0);
    await expect(main.getByRole('button')).toHaveCount(0);
  });
});
