import { expect, test } from './fixtures/test';

const REJECT = 'Reject this proposal';

test.describe('the type sheet', () => {
  test('[TAX-10] [TAX-13] [TAX-14] [CL-TAX-16] [CL-IHM-04] shows a proposal of its own with its sources, rejects it twice confirmed, then reopens it', async ({
    page,
    instance,
  }) => {
    const { type, sources } = await instance.seed('own-type-to-reject');

    await page.goto(`/types/${type.id}`);

    await expect(page.getByRole('heading', { level: 1, name: 'Type sheet' })).toBeVisible();
    await expect(page.getByText('Times in Paris time')).toBeVisible();
    await expect(page.getByText(type.name, { exact: true })).toBeVisible();
    await expect(page.getByText('Proposed', { exact: true }).first()).toBeVisible();
    await expect(page.getByRole('link', { name: sources[0].url })).toBeVisible();
    await expect(page.getByRole('link', { name: sources[1].url })).toBeVisible();
    await expect(page.getByText('Wed 14 Oct 2026', { exact: true })).toBeVisible();
    await expect(page.getByText('Thu 15 Oct 2026, 20:30', { exact: true })).toBeVisible();

    await page.getByRole('radio', { name: 'Not datable' }).check();
    await page.getByRole('textbox', { name: 'Comment' }).fill('No date can be pinned.');
    await page.getByRole('button', { name: REJECT }).click();
    const first = page.getByRole('alertdialog', { name: 'Reject this proposal?' });
    await first.getByRole('button', { name: 'Reject the proposal' }).click();
    const second = page.getByRole('alertdialog', { name: 'Erase its illustration sources?' });
    await second.getByRole('button', { name: 'Reject and erase the sources' }).click();

    await expect(page.getByRole('button', { name: 'Reopen this type' })).toBeVisible();
    await expect(page.getByText('Not datable', { exact: true })).toBeVisible();
    await expect(page.getByText('No date can be pinned.', { exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: sources[0].url })).toBeHidden();

    await page.getByRole('button', { name: 'Reopen this type' }).click();

    await expect(page.getByRole('button', { name: REJECT })).toBeVisible();
    await expect(page.getByText('No date can be pinned.', { exact: true })).toBeHidden();
  });
});
