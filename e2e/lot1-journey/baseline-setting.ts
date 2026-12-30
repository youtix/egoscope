// The minimum size of a season baseline, lowered for the invented league, as the owner of an
// app that follows it would. A team of that league plays ten games in a regular season, so a
// baseline holds nine once the measured game is set aside, and the default minimum of ten would
// leave every case without a measure. The screen has a journey of its own, which proves the rest.
//
// The screen lists every parameter, and a check of the accessibility watch takes seconds there,
// most of the time that an assertion has. So the leg acts on that screen, each action checked
// and given the time of the test, and reads what it saved in the journal, a short page.
import { expect } from '../fixtures/test';

import type { Page } from '@playwright/test';

const PARAMETERS = '/settings/parameters';
const PARAMETER = 'Minimum baseline size';
const LEAGUE_MINIMUM = '9';
const CHANGED = 'Minimum baseline size changed from 10 games to 9 games.';

/** Goes from the navigation bar to the More menu, then to the screen that its `entry` names. */
async function openFromMore(page: Page, entry: string): Promise<void> {
  await page.getByRole('navigation').getByRole('link', { name: 'More', exact: true }).click();
  await expect(page).toHaveURL('/more');
  await page.getByRole('main').getByRole('link', { name: entry, exact: true }).click();
}

/** Saves the minimum of the league behind its confirmation, and waits for the whole answer. */
async function saveMinimum(page: Page): Promise<void> {
  const setting = page
    .getByRole('listitem')
    .filter({ has: page.getByRole('heading', { name: PARAMETER, exact: true }) });
  await setting.getByRole('textbox', { name: PARAMETER, exact: true }).fill(LEAGUE_MINIMUM);
  await setting.getByRole('button', { name: 'Save the value' }).click();
  const answered = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' && new URL(response.url()).pathname === PARAMETERS,
  );
  await page
    .getByRole('alertdialog', { name: `Save the new value of ${PARAMETER}?` })
    .getByRole('button', { name: 'Save and recalculate' })
    .click();
  const answer = await answered;
  await answer.finished();
}

/** Sets the minimum size of a baseline to what a season of the invented league allows. */
export async function setLeagueBaseline(page: Page): Promise<void> {
  await openFromMore(page, 'Settings');
  await expect(page).toHaveURL('/settings');
  await page.getByRole('link', { name: 'Open the parameters' }).click();
  await page.waitForURL(PARAMETERS);
  await saveMinimum(page);

  await openFromMore(page, 'Activity journal');
  await expect(page).toHaveURL('/journal');
  await expect(page.getByRole('main').getByText(CHANGED)).toBeVisible();
}
