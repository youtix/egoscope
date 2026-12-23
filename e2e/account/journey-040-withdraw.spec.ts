// The withdrawal of a sensitive event, which grows the count of withdrawn events of the whole
// installation and so runs on the account server. It withdraws the two events of its own
// `own-player-to-delete` instance in turn, and leaves the account and its clock as they are.
import { expect, test } from '../fixtures/test';
import { logInAsOwner } from './account-state';

import type { Page } from '@playwright/test';

// Two withdrawals on pages that the accessibility watch checks: three times Playwright's
// thirty seconds.
const TWO_WITHDRAWALS_MS = 90_000;
const SCREEN = 'Withdraw and erase this event';
const GONE = 'This item no longer exists';
const WITHDRAWN = 'An event was withdrawn.';
// What a calendar-derived event adds to the limits (CL-DSN-09).
const CALENDAR_LIMIT = /A later full derivation can bring it back once 56 days have passed/u;

/** Opens the withdrawal screen of the event `eventId` from its page, which shows `description`. */
async function openWithdrawal(page: Page, eventId: number, description: string): Promise<void> {
  await page.goto(`/events/${String(eventId)}`);
  await expect(page.getByText(description).first()).toBeVisible();
  await page.getByRole('link', { name: SCREEN }).click();
  await expect(page).toHaveURL(`/events/${String(eventId)}/withdraw`);
  await expect(page.getByRole('heading', { level: 1, name: SCREEN })).toBeVisible();
  await expect(page.getByText(description).first()).toBeVisible();
}

/** Agrees to both questions, the first of which says `draft` when it is given. */
async function withdraw(page: Page, draft: string | null): Promise<void> {
  await page.getByRole('button', { name: 'Withdraw and erase', exact: true }).click();
  const first = page.getByRole('alertdialog', { name: 'Withdraw and erase this event?' });
  await expect(first).toBeVisible();
  await expect(first.getByText(draft ?? 'import draft')).toHaveCount(draft === null ? 0 : 1);
  await first.getByRole('button', { name: 'Continue the withdrawal' }).click();
  const second = page.getByRole('alertdialog', { name: 'Erase this event for good?' });
  await second.getByRole('button', { name: 'Erase the event for good' }).click();
  await expect(page.getByText(WITHDRAWN)).toBeVisible();
}

/** Expects the generic page at the address of the event and of its withdrawal, never `description`. */
async function expectGone(page: Page, eventId: number, description: string): Promise<void> {
  for (const address of [`/events/${String(eventId)}`, `/events/${String(eventId)}/withdraw`]) {
    await page.goto(address);
    await expect(page.getByRole('heading', { level: 1, name: GONE })).toBeVisible();
    await expect(page.getByText(description)).toHaveCount(0);
  }
}

test.describe('the withdrawal of an event', () => {
  test('[DSN-28] [IHM-68] [CL-DSN-19] [CL-DSN-22] withdraws a historical event, then a calendar-derived one: each shows its limits, asks twice, tells the result, and neither Back nor its address shows it again', async ({
    page,
    instance,
  }) => {
    test.setTimeout(TWO_WITHDRAWALS_MS);
    await logInAsOwner(page);
    const { player, historicalEvent, calendarEvent, trackedCase } =
      await instance.seed('own-player-to-delete');
    const draft = `The import draft in progress for ${player.name} will be discarded.`;

    await openWithdrawal(page, historicalEvent.id, historicalEvent.description);
    await expect(page.getByText(/rotate out, at most 56 days\./u)).toBeVisible();
    await expect(page.getByText(draft)).toBeVisible();
    await expect(page.getByText(CALENDAR_LIMIT)).toHaveCount(0);
    await withdraw(page, draft);

    // The result names nothing, and stays when the owner leaves the app and comes back to it.
    await expect(page.getByText(historicalEvent.description)).toHaveCount(0);
    await expect(page.getByText(player.name)).toHaveCount(0);
    const elsewhere = await page.context().newPage();
    await elsewhere.bringToFront();
    await elsewhere.close();
    await page.bringToFront();
    await expect(page.getByText(WITHDRAWN)).toBeVisible();

    await page.goBack();
    await expect(page).toHaveURL(`/events/${String(historicalEvent.id)}`);
    await expect(page.getByRole('heading', { level: 1, name: GONE })).toBeVisible();
    await expect(page.getByText(historicalEvent.description)).toHaveCount(0);
    await expectGone(page, historicalEvent.id, historicalEvent.description);

    // The first withdrawal discarded the draft, so that the second announces none.
    await openWithdrawal(page, calendarEvent.id, calendarEvent.description);
    await expect(page.getByText(CALENDAR_LIMIT)).toBeVisible();
    await expect(page.getByRole('link', { name: 'Open the case' })).toHaveAttribute(
      'href',
      `/cases/${String(trackedCase.id)}`,
    );
    await expect(page.getByText(/import draft in progress/u)).toHaveCount(0);
    await withdraw(page, null);

    await page.getByRole('link', { name: "Go to the player's page" }).click();
    await expect(page).toHaveURL(`/players/${player.id}`);
    await expect(page.getByRole('heading', { level: 1, name: player.name })).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(`/events/${String(calendarEvent.id)}/withdraw`);
    await expect(page.getByText(calendarEvent.description)).toHaveCount(0);
    await expectGone(page, calendarEvent.id, calendarEvent.description);
  });
});
