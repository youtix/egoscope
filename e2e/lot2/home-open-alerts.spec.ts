import { assertNoBettingWords } from '@/lib/wording';

import { expect, test } from '../fixtures/test';

const ANSEL = 'Ansel Varga';
const SHEET_LINK = /^Sheet no\. \d+$/u;

// The scenario writes an open sheet whose alert is already sent, so the owner who opens the app
// without the message has only the app to find it. This journey only reads: other journeys add
// sheets to the same server, so it finds its line by what the line shows, never by its place.
test.describe('a notified alert found without its message', () => {
  test('[CA-TEL-01] shows the sheet on Home and in the alert list', async ({ page }) => {
    const seeded = await page.request.post('/api/test/seed', {
      data: { scenarios: ['open-alert-sheet'] },
    });
    expect(seeded.ok()).toBe(true);

    await page.goto('/');
    const line = page
      .getByRole('list', { name: 'Open alert sheets', exact: true })
      .getByRole('listitem')
      .filter({ hasText: ANSEL })
      .filter({ hasText: 'Media storm' })
      .filter({ has: page.getByText('Expected game', { exact: true }) })
      .filter({ hasNot: page.getByText('Late', { exact: true }) })
      .first();
    const link = line.getByRole('link', { name: SHEET_LINK });
    await expect(link).toBeVisible();
    const name = await link.innerText();
    assertNoBettingWords(await page.getByRole('main').innerText());
    await link.click();

    await expect(page).toHaveURL(`/alerts/${name.replace('Sheet no. ', '')}`);
    await expect(page.getByRole('heading', { level: 1, name: 'Alert sheet' })).toBeVisible();

    await page.goto('/alerts');
    await page.getByRole('combobox', { name: 'Player' }).selectOption({ label: ANSEL });
    await page.getByRole('button', { name: 'Show the alert sheets' }).click();

    await expect(page).toHaveURL(/[?&]player=[0-9a-f-]{36}/u);
    await expect(
      page
        .getByRole('list', { name: 'Open', exact: true })
        .getByRole('link', { name, exact: true }),
    ).toBeVisible();
  });
});
