import { expect, test } from './fixtures/test';

import type { Page } from '@playwright/test';

// The per-caller scenario whose paused player this journey reactivates, pauses and
// withdraws: a player of its own, which no other journey sees.
const OWN_PROFILED_PLAYER = 'own-profiled-player';

/** A status change as the owner makes it, and the history lines it leaves. */
type Change = Readonly<{
  trigger: string;
  reason: string;
  confirm: string;
  /** The text of the line that the change adds to the status history. */
  line: string;
  /** How many lines of the history hold that text once the change is made. */
  count: number;
}>;

/**
 * Opens the dialog of the status change `trigger`, chooses `reason`, confirms with
 * `confirm`, and waits for the history line that the change adds.
 */
async function changeStatus(
  page: Page,
  { trigger, reason, confirm, line, count }: Change,
): Promise<void> {
  await page.getByRole('button', { name: trigger, exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('combobox', { name: 'Reason' }).selectOption({ label: reason });
  await dialog.getByRole('button', { name: confirm }).click();
  await expect(page.getByRole('listitem').filter({ hasText: line })).toHaveCount(count);
  await expect(dialog).toBeHidden();
}

test.describe('the identity block of the player page', () => {
  test('[JOU-27] [JOU-15] [CL-JOU-12] [JOU-10] reactivates, pauses and withdraws a player, offering at each status only the changes it allows', async ({
    page,
    instance,
  }) => {
    const { player } = await instance.seed(OWN_PROFILED_PLAYER);

    await page.goto(`/players/${player.id}`);

    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Player page');
    await expect(page.getByText('Times in Paris time')).toBeVisible();
    await expect(page.getByRole('heading', { level: 2, name: player.name })).toBeVisible();
    await expect(
      page.getByRole('status').filter({ hasText: 'Mapping to establish' }),
    ).toBeVisible();
    await expect(page.getByRole('link', { name: 'Edit identity' })).toHaveAttribute(
      'href',
      `/players/${player.id}/edit`,
    );
    await expect(page.getByRole('button', { name: 'Pause', exact: true })).toHaveCount(0);

    await changeStatus(page, {
      trigger: 'Reactivate',
      reason: 'Other',
      confirm: 'Confirm the reactivation',
      line: 'changed from Paused to Active, reason: Other',
      count: 1,
    });
    await expect(page.getByRole('button', { name: 'Reactivate', exact: true })).toHaveCount(0);

    await changeStatus(page, {
      trigger: 'Pause',
      reason: 'No reason',
      confirm: 'Confirm the pause',
      line: 'changed from Active to Paused',
      count: 2,
    });

    await changeStatus(page, {
      trigger: 'Reactivate',
      reason: 'No reason',
      confirm: 'Confirm the reactivation',
      line: 'changed from Paused to Active',
      count: 2,
    });

    await changeStatus(page, {
      trigger: 'Withdraw',
      reason: 'End of career',
      confirm: 'Confirm the withdrawal',
      line: 'changed from Active to Withdrawn, reason: End of career',
      count: 1,
    });
    await expect(page.getByRole('link', { name: 'Delete player data' })).toHaveAttribute(
      'href',
      `/players/${player.id}/delete`,
    );
    await expect(page.getByRole('button', { name: 'Withdraw', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Reactivate', exact: true })).toBeVisible();
  });

  test('[CL-IHM-18] shows the player as another page changed him when it refuses a withdrawal, then withdraws him', async ({
    page,
    instance,
    accessibility,
  }) => {
    const { player } = await instance.seed(OWN_PROFILED_PLAYER);
    const other = await page.context().newPage();
    await accessibility.watch(other);
    for (const opened of [page, other]) {
      await opened.goto(`/players/${player.id}`);
      await expect(opened.getByRole('heading', { level: 2, name: player.name })).toBeVisible();
    }

    await changeStatus(other, {
      trigger: 'Reactivate',
      reason: 'No reason',
      confirm: 'Confirm the reactivation',
      line: 'changed from Paused to Active',
      count: 1,
    });

    await page.getByRole('button', { name: 'Withdraw', exact: true }).click();
    const confirm = page.getByRole('dialog').getByRole('button', {
      name: 'Confirm the withdrawal',
    });
    await confirm.click();

    const notice = page.getByRole('alert').filter({ hasText: 'Changed elsewhere' });
    await expect(notice.getByRole('heading', { name: 'Current version' })).toBeVisible();
    await expect(notice.getByRole('definition').filter({ hasText: /^Active$/u })).toBeVisible();

    await confirm.click();

    await expect(
      page.getByRole('listitem').filter({ hasText: 'changed from Active to Withdrawn' }),
    ).toHaveCount(1);
  });
});
