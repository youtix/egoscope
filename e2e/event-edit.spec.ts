import { expect, test } from './fixtures/test';

import type { Page } from '@playwright/test';

// The per-caller scenario of a profiled player with one historical media storm, which the
// journey may change without touching any other journey or device.
const OWN_PROFILED_PLAYER = 'own-profiled-player';
const OFFLINE_REASON = 'Unavailable offline: connect to the internet to do this.';
const FIELDS_REFUSED = 'Correct the fields marked below, then save again.';
// The terms that label fields of the form, each with its definition of glossary section 7.7.
const FIELD_TERMS = [
  ['Type', 'A category of events, defined by a type sheet you validated.'],
  [
    'Research confidence',
    "The level, high, medium or low, that the research AI gives each historical event under the prompt's rule.",
  ],
] as const;

/** Opens the correction of the event `eventId`. */
async function openCorrection(page: Page, eventId: number): Promise<void> {
  await page.goto(`/events/${String(eventId)}/edit`);
  await expect(page.getByRole('heading', { level: 1, name: 'Correct an event' })).toBeVisible();
}

/** Saves the correction that `page` shows. */
async function save(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Save the correction' }).click();
}

test.describe('the correction of a historical event', () => {
  test('[IMP-32] [CL-IMP-31] corrects the description and a time of 00:00 in the owner’s zone, then opens the event page', async ({
    page,
    instance,
  }) => {
    const { event } = await instance.seed(OWN_PROFILED_PLAYER);
    const corrected = `A corrected media storm, instance ${instance.key}.`;
    await openCorrection(page, event.id);
    await expect(page.getByText('Times in Paris time')).toBeVisible();

    await page.getByLabel('Description').fill(corrected);
    const publicDate = page.getByRole('group', { name: 'Public date' });
    await expect(publicDate.getByLabel('Date')).toHaveValue(event.referenceDateOn);
    await publicDate.getByLabel('Time', { exact: true }).fill('00:00');
    await save(page);

    await expect(page).toHaveURL(new RegExp(`/events/${String(event.id)}$`, 'u'));
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Event page');
    await expect(page.getByText(corrected)).toBeVisible();
  });

  test('[IMP-32] [CL-IMP-37] shows a refused change beside its field and keeps the input, a new source included', async ({
    page,
    instance,
  }) => {
    const { event } = await instance.seed(OWN_PROFILED_PLAYER);
    const added = `https://daily.example.org/own-profiled-player/${instance.key}`;
    await openCorrection(page, event.id);

    await page.getByRole('button', { name: 'Add a source' }).click();
    const source = page.getByRole('group', { name: 'Source 2' });
    await source.getByLabel('Link').fill(added);
    await source.getByRole('group', { name: 'Published' }).getByLabel('Date').fill('2024-11-20');
    await page.getByLabel('Description').fill('');
    await save(page);

    await expect(
      page.getByRole('alert').filter({ hasText: 'The correction was not saved' }),
    ).toContainText(FIELDS_REFUSED);
    await expect(page.getByLabel('Description')).toHaveAccessibleDescription(
      'This change is refused: the description is missing. Correct the description, then save again.',
    );
    await expect(source.getByLabel('Link')).toHaveValue(added);
    await expect(page.getByLabel('Description')).toHaveValue('');
  });

  test('[IHM-15] [CL-IHM-26] opens the definitions of the type and of the research confidence beside their labels', async ({
    page,
    instance,
  }) => {
    const { event } = await instance.seed(OWN_PROFILED_PLAYER);
    await openCorrection(page, event.id);

    for (const [name, definition] of FIELD_TERMS) {
      const text = page.getByText(definition, { exact: true });
      await page.getByRole('button', { name, exact: true }).click();
      await expect(text).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(text).toBeHidden();
    }
  });

  test('[IHM-58] [CL-IHM-18] disables the save offline, and says why', async ({
    page,
    instance,
  }) => {
    const { event } = await instance.seed(OWN_PROFILED_PLAYER);
    await openCorrection(page, event.id);

    await page.context().setOffline(true);

    const button = page.getByRole('button', { name: 'Save the correction' });
    await expect(button).toBeDisabled();
    await expect(button).toHaveAccessibleDescription(OFFLINE_REASON);

    await page.context().setOffline(false);

    await expect(button).toBeEnabled();
  });

  test('[CL-IHM-18] shows the current version of an event changed on another page, keeps the input, then saves it', async ({
    page,
    instance,
    accessibility,
  }) => {
    const { event } = await instance.seed(OWN_PROFILED_PLAYER);
    const mine = `My own description, instance ${instance.key}.`;
    const other = await page.context().newPage();
    await accessibility.watch(other);
    await openCorrection(page, event.id);
    await openCorrection(other, event.id);

    await other.getByLabel('Research confidence').selectOption('Low');
    await save(other);
    await expect(other.getByRole('heading', { level: 1 })).toHaveText('Event page');

    await page.getByLabel('Description').fill(mine);
    await save(page);

    const notice = page.getByRole('alert').filter({ hasText: 'Changed elsewhere' });
    await expect(notice.getByRole('heading', { name: 'Current version' })).toBeVisible();
    await expect(notice.getByRole('definition').filter({ hasText: /^Low$/u })).toBeVisible();
    await expect(page.getByLabel('Description')).toHaveValue(mine);
    await expect(page.getByLabel('Research confidence')).toHaveValue('high');

    await save(page);

    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Event page');
    await expect(page.getByText(mine)).toBeVisible();
  });
});
