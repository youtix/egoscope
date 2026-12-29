// The withdrawal of a sensitive event, which grows the count of withdrawn events of the whole
// installation and so runs on the account server. It withdraws the two events of its own
// `own-player-to-delete` instance in turn, and leaves the account and its clock as they are.
import { expect, test } from '../fixtures/test';
import { logInAsOwner } from './account-state';

import type { Locator, Page } from '@playwright/test';

// Two withdrawals on pages that the accessibility watch checks: three times Playwright's
// thirty seconds.
const TWO_WITHDRAWALS_MS = 90_000;
// How many times the app reads the screen of the result again.
const READINGS = 2;
const SCREEN = 'Withdraw and erase this event';
const GONE = 'This item no longer exists';
const WITHDRAWN = 'An event was withdrawn.';
// What a calendar-derived event adds to the limits (CL-DSN-09).
const CALENDAR_LIMIT = /A later full derivation can bring it back once 56 days have passed/u;

/** The places where the owner sees `text`: the router keeps the pages he left, hidden, in the document. */
function shown(page: Page, text: string): Locator {
  return page.getByText(text).filter({ visible: true });
}

/**
 * Goes back in the history of `page`, within its document, to `address`, whose object is
 * gone, and tells whether any frame on the way showed `description`, however briefly. The
 * hidden page that the document still holds as it leaves proves that the look finds the text.
 */
async function wasShownOnTheWayBack(
  page: Page,
  address: string,
  description: string,
): Promise<boolean> {
  const frames = await page.evaluateHandle((text) => {
    const seen = { isFound: false, isShown: false };
    const look = (): void => {
      const holders = [...document.querySelectorAll('main *')].filter(
        (element) => element.childElementCount === 0 && element.textContent.includes(text),
      );
      seen.isFound ||= holders.length > 0;
      seen.isShown ||= holders.some((element) => element.checkVisibility());
      requestAnimationFrame(look);
    };
    look();
    return seen;
  }, description);
  await page.goBack();
  await expect(page).toHaveURL(address);
  await expect(page.getByRole('heading', { level: 1, name: GONE })).toBeVisible();
  const { isFound, isShown } = await frames.jsonValue();
  expect(isFound, 'The look never found the text, even hidden').toBe(true);
  return isShown;
}

/** Opens the withdrawal screen of the event `eventId` from its page, which shows `description`. */
async function openWithdrawal(page: Page, eventId: number, description: string): Promise<void> {
  await page.goto(`/events/${String(eventId)}`);
  await expect(shown(page, description).first()).toBeVisible();
  await page.getByRole('link', { name: SCREEN }).click();
  await expect(page).toHaveURL(`/events/${String(eventId)}/withdraw`);
  await expect(page.getByRole('heading', { level: 1, name: SCREEN })).toBeVisible();
  await expect(shown(page, description).first()).toBeVisible();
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

/**
 * Takes the network away from the device, then gives it back, on which the app reads the
 * screen at `path` again (IHM-04): done once the server has sent that screen whole.
 */
async function reconnect(page: Page, path: string): Promise<void> {
  const offline = page.getByRole('status').filter({ hasText: /^Offline/u });
  await page.context().setOffline(true);
  await expect(offline).toBeVisible();
  const readAgain = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === path &&
      response.request().method() === 'GET' &&
      response.ok(),
  );
  await page.context().setOffline(false);
  const response = await readAgain;
  await response.finished();
  await expect(offline).toBeHidden();
}

/** Expects the generic page at the address of the event and of its withdrawal, never `description`. */
async function expectGone(page: Page, eventId: number, description: string): Promise<void> {
  for (const address of [`/events/${String(eventId)}`, `/events/${String(eventId)}/withdraw`]) {
    await page.goto(address);
    await expect(page.getByRole('heading', { level: 1, name: GONE })).toBeVisible();
    await expect(shown(page, description)).toHaveCount(0);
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

    // The result names nothing. Back comes at once: the app reads the screen again when the
    // network returns, which drops by itself the pages that the withdrawal must drop.
    await expect(shown(page, historicalEvent.description)).toHaveCount(0);
    await expect(shown(page, player.name)).toHaveCount(0);
    const eventPage = `/events/${String(historicalEvent.id)}`;
    expect(await wasShownOnTheWayBack(page, eventPage, historicalEvent.description)).toBe(false);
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

    // The result stays when the app reads the screen again, whose event is gone: the second
    // reading finds what the first one left on the screen.
    for (let reading = 1; reading <= READINGS; reading += 1) {
      await reconnect(page, `/events/${String(calendarEvent.id)}/withdraw`);
      await expect(page.getByText(WITHDRAWN)).toBeVisible();
    }

    await page.getByRole('link', { name: "Go to the player's page" }).click();
    await expect(page).toHaveURL(`/players/${player.id}`);
    await expect(page.getByRole('heading', { level: 1, name: 'Player page' })).toBeVisible();
    await expect(shown(page, player.name).first()).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(`/events/${String(calendarEvent.id)}/withdraw`);
    await expect(page.getByText(WITHDRAWN)).toBeVisible();
    await expect(shown(page, calendarEvent.description)).toHaveCount(0);
    await expectGone(page, calendarEvent.id, calendarEvent.description);
  });
});
