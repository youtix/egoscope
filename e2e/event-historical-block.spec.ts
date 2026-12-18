import { expect, test } from './fixtures/test';

// The per-caller scenario of each journey: a player of the test's own, with one historical
// media storm that his import brought, high confidence, established precedence, no warning.
const OWN_PROFILED_PLAYER = 'own-profiled-player';
const REMINDER = 'An event is never deleted because of the game that followed it.';
// What the address of a deleted event answers: the one not-found screen (CL-IHM-19).
const NO_LONGER_EXISTS = 'This item no longer exists';

test.describe('the historical block of the event page', () => {
  test("[CA-IMP-20] [IMP-33] [IMP-19] [IMP-31] [CL-IHM-19] shows what the import traced, then deletes the event for a reason after the reminder and two questions, leads to the player's page, and its address no longer names it", async ({
    page,
    instance,
  }) => {
    const { player, imported, event } = await instance.seed(OWN_PROFILED_PLAYER);

    await page.goto(`/events/${String(event.id)}`);

    await expect(page.getByRole('heading', { name: 'Import details' })).toBeVisible();
    await expect(page.getByText(`Import no. ${String(imported.sequenceNumber)}`)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Research confidence' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Precedence' })).toBeVisible();
    const reasons = page.getByRole('radiogroup', { name: 'Reason' });
    await expect(reasons).toHaveAccessibleDescription(REMINDER);

    await reasons.getByRole('radio', { name: 'Other', exact: true }).check();
    await page.getByRole('textbox', { name: 'Precision' }).fill('Reported twice by one outlet');
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    const first = page.getByRole('alertdialog', { name: 'Delete this event?' });
    await first.getByRole('button', { name: 'Continue deleting' }).click();
    const second = page.getByRole('alertdialog', { name: 'Delete this event for good?' });
    await second.getByRole('button', { name: 'Delete the event for good' }).click();

    await expect(page).toHaveURL(`/players/${player.id}`);
    await expect(page.getByRole('heading', { name: 'No event yet' })).toBeVisible();
    // The router keeps the event page it left, hidden, beside the player's page.
    await expect(page.getByText(event.description)).toBeHidden();

    await page.goto(`/events/${String(event.id)}`);

    await expect(page.getByRole('heading', { level: 1 })).toHaveText(NO_LONGER_EXISTS);
  });

  test('[CA-IMP-20] [IMP-33] refuses the reason Other without a precision, keeping the event and the choice', async ({
    page,
    instance,
  }) => {
    const { event } = await instance.seed(OWN_PROFILED_PLAYER);
    await page.goto(`/events/${String(event.id)}`);

    await page.getByRole('radio', { name: 'Other', exact: true }).check();
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    await page
      .getByRole('alertdialog', { name: 'Delete this event?' })
      .getByRole('button', { name: 'Continue deleting' })
      .click();
    await page
      .getByRole('alertdialog', { name: 'Delete this event for good?' })
      .getByRole('button', { name: 'Delete the event for good' })
      .click();

    const summary = page.getByRole('alert').filter({ hasText: 'The event was not deleted' });
    await expect(summary).toContainText('Write a short precision: the reason Other requires one.');
    await expect(page).toHaveURL(`/events/${String(event.id)}`);
    await expect(page.getByRole('radio', { name: 'Other', exact: true })).toBeChecked();
  });

  test('[CA-IMP-20] [IHM-58] makes Delete unavailable offline and says why', async ({
    page,
    instance,
  }) => {
    const { event } = await instance.seed(OWN_PROFILED_PLAYER);
    await page.goto(`/events/${String(event.id)}`);
    const remove = page.getByRole('button', { name: 'Delete', exact: true });
    await expect(remove).toBeEnabled();

    await page.context().setOffline(true);

    await expect(remove).toBeDisabled();
    await expect(remove).toHaveAccessibleDescription(
      'Unavailable offline: connect to the internet to do this.',
    );

    await page.context().setOffline(false);

    await expect(remove).toBeEnabled();
  });
});
