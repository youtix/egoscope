// The withdrawal of the two events of its own `own-bereavement-event` instance, after which no
// screen mentions them. It grows the count of withdrawn events of the whole installation, so it
// runs on the account server, and leaves the account and its clock as they are. Each absence is
// read by the locator that found the text before the withdrawal, on a page that shows something
// that only the page expected shows.
import { formatDate, toIsoDate } from '@/lib/time';
import { formatCount, sentence } from '@/lib/wording';

import { expect, test } from '../fixtures/test';
import { logInAsOwner } from './account-state';

import type { InstanceAnswer } from '../fixtures/instances';
import type { Locator, Page } from '@playwright/test';

type Written = InstanceAnswer<'own-bereavement-event'>;
type OwnEvent = Written['events'][number];

// Two withdrawals and about twenty pages that the accessibility watch checks.
const JOURNEY_MS = 180_000;
// How long the calculation that a withdrawal requested may take to drop the profile.
const RECALCULATION_MS = 30_000;
const LOOK_MS = 2000;
// The journal of one day holds a few pages of `display.listPageSize` on this server: a list
// that goes on past this many pages has a pager that never ends.
const MAX_PAGES = 30;
const GONE = 'This item no longer exists';
const WITHDRAWN = 'An event was withdrawn.';
const SCREEN = 'Withdraw and erase this event';
// The technical detail of the entry that names an event of the instance, which no other
// writer of this server records.
const DETAIL = 'historical-event-correction';

/** The places where the owner sees `text`: the router keeps the pages left, hidden. */
function shown(page: Page, text: string): Locator {
  return page.getByText(text).filter({ visible: true });
}

const goneHeading = (page: Page): Locator => page.getByRole('heading', { level: 1, name: GONE });
const dayOf = (event: OwnEvent): string => formatDate(toIsoDate(event.referenceDateOn));
/** What the journal calls `event` while it exists. */
const eventName = ({ eventType, player }: Written, event: OwnEvent): string =>
  `the ${eventType.name} event of ${player.name} on ${dayOf(event)}`;

/** The events that the page of the player lists, and the one of them dated as `event`. */
const listedEvents = (page: Page): Locator =>
  page.getByRole('listitem').filter({ hasText: 'Reference date' });
const listed = (page: Page, event: OwnEvent): Locator =>
  listedEvents(page).filter({ hasText: dayOf(event) });

/** The line of the import history that says `added` events were added. */
function importTally(page: Page, added: number): Locator {
  const none = formatCount(0);
  return page.getByRole('region', { name: 'Import history' }).getByText(
    sentence('backtests.importTally', {
      added: formatCount(added),
      duplicates: none,
      ignored: none,
      refused: none,
      deleted: none,
    }),
  );
}

/** Opens "Method and limits" and gives its region of withdrawn events. */
async function withdrawnRegion(page: Page): Promise<Locator> {
  await page.goto('/method');
  const region = page.getByRole('region', { name: 'Withdrawn events' });
  await expect(region.getByRole('paragraph').first()).toHaveText(/^[\d,]+$/u);
  return region;
}

/** The count of withdrawn events that "Method and limits" reads. */
async function withdrawnCount(page: Page): Promise<number> {
  const region = await withdrawnRegion(page);
  const text = await region.getByRole('paragraph').first().innerText();
  return Number(text.replaceAll(',', ''));
}

/** Opens the entry `event.entryId` of the journal, with its technical details asked for. */
async function openEntry(page: Page, event: OwnEvent): Promise<void> {
  await page.goto(`/journal?entry=${String(event.entryId)}`);
  const details = page.getByRole('link', { name: 'Show the technical details' });
  await details.click();
  await expect(details).toHaveCount(0);
}

/** The text of every page of the journal of `day`, with its technical details shown. */
async function journalOfDay(page: Page, day: string): Promise<string> {
  // The screen reads its details mark as the filter form sends it, `on`; the export, as `1`.
  await page.goto(`/journal?from=${day}&to=${day}&details=on`);
  const list = page.getByRole('list', { name: 'Journal entries' });
  const nextLink = page
    .getByRole('navigation', { name: 'Pages of the journal' })
    .getByRole('link', { name: 'Next page' });
  const texts: string[] = [];
  for (let count = 1; count <= MAX_PAGES; count += 1) {
    await expect(list).toBeVisible();
    texts.push(await list.innerText());
    if ((await nextLink.count()) === 0) {
      return texts.join('\n');
    }
    const next = new URL((await nextLink.getAttribute('href')) ?? '', page.url()).href;
    await nextLink.click();
    await expect(page).toHaveURL(next);
  }
  throw new Error(`The journal shows more than ${String(MAX_PAGES)} pages of one day.`);
}

/** The export of the journal of `day`, with the technical details. */
async function exportOfDay(page: Page, day: string): Promise<string> {
  const answer = await page.request.get(`/api/exports/journal?from=${day}&to=${day}&details=1`);
  expect(answer.status()).toBe(200);
  return answer.text();
}

/** How many entries of `journal` say that an event was withdrawn. */
const withdrawals = (journal: string): number => journal.split(WITHDRAWN).length - 1;

/** Withdraws `event` from the page of the player, and goes back there. */
async function withdraw(page: Page, { player, eventType }: Written, event: OwnEvent) {
  await listed(page, event).getByRole('link', { name: eventType.name }).click();
  await expect(page).toHaveURL(`/events/${String(event.id)}`);
  await page.getByRole('link', { name: SCREEN }).click();
  await expect(page.getByRole('heading', { level: 1, name: SCREEN })).toBeVisible();
  await expect(page.getByText(/rotate out, at most 56 days\./u)).toBeVisible();
  await page.getByRole('button', { name: 'Withdraw and erase', exact: true }).click();
  const first = page.getByRole('alertdialog', { name: 'Withdraw and erase this event?' });
  await first.getByRole('button', { name: 'Continue the withdrawal' }).click();
  const second = page.getByRole('alertdialog', { name: 'Erase this event for good?' });
  await second.getByRole('button', { name: 'Erase the event for good' }).click();
  await expect(page.getByText(WITHDRAWN)).toBeVisible();
  await page.getByRole('link', { name: "Go to the player's page" }).click();
  await expect(page).toHaveURL(`/players/${player.id}`);
}

test.describe('the withdrawal of an event, everywhere', () => {
  test('[CA-IHM-22] [CA-DSN-12] [CA-DSN-13] [CA-TRV-39] withdraws two events of the death of a loved one, after which no screen, journal entry or export mentions them, and the method page counts two more', async ({
    page,
    instance,
  }) => {
    test.setTimeout(JOURNEY_MS);
    await logInAsOwner(page);
    const written = await instance.seed('own-bereavement-event');
    const { player, day } = written;
    const [first, second] = written.events;
    const playerPage = `/players/${player.id}`;
    const profilePage = `${playerPage}/profiles/${written.eventType.id}`;
    const eventPage = `/events/${String(first.id)}`;

    // Before: each place finds what the withdrawal must take away.
    const before = await withdrawnCount(page);
    await page.goto(profilePage);
    await expect(shown(page, first.description)).toBeVisible();
    await expect(shown(page, second.description)).toBeVisible();
    await page.goto(eventPage);
    await expect(shown(page, first.description).first()).toBeVisible();
    await expect(shown(page, first.sourceTitle).first()).toBeVisible();
    await openEntry(page, first);
    await expect(shown(page, eventName(written, first))).toBeVisible();
    await expect(page.getByRole('definition')).toHaveText([DETAIL]);
    const journalBefore = await journalOfDay(page, day);
    expect(journalBefore).toContain(player.name);
    expect(journalBefore).toContain(DETAIL);
    const exported = await exportOfDay(page, day);
    expect(exported).toContain(eventName(written, first));
    expect(exported).toContain(DETAIL);
    await page.goto(playerPage);
    await expect(listed(page, first)).toHaveCount(1);
    await expect(listedEvents(page)).toHaveCount(2);
    await expect(importTally(page, 2)).toBeVisible();

    // The first event, then every place that showed it.
    await withdraw(page, written, first);
    await expect(listed(page, second)).toHaveCount(1);
    await expect(listed(page, first)).toHaveCount(0);
    await expect(listedEvents(page)).toHaveCount(1);
    await expect(importTally(page, 1)).toBeVisible();
    await page.goto(profilePage);
    await expect(shown(page, second.description)).toBeVisible();
    await expect(shown(page, first.description)).toHaveCount(0);
    await page.goto(eventPage);
    await expect(goneHeading(page)).toBeVisible();
    await expect(shown(page, first.description)).toHaveCount(0);
    await expect(shown(page, first.sourceTitle)).toHaveCount(0);
    await openEntry(page, first);
    await expect(shown(page, 'You corrected an item that no longer exists.')).toBeVisible();
    await expect(shown(page, eventName(written, first))).toHaveCount(0);
    await expect(page.getByRole('definition')).toHaveCount(0);

    // The second event empties the player: no event, then no profile once the calculation ran.
    await page.goto(playerPage);
    await withdraw(page, written, second);
    await expect(page.getByText('No event yet')).toBeVisible();
    await expect(listedEvents(page)).toHaveCount(0);
    await expect(importTally(page, 0)).toBeVisible();
    await expect(async () => {
      await page.goto(profilePage);
      await expect(goneHeading(page)).toBeVisible({ timeout: LOOK_MS });
    }).toPass({ timeout: RECALCULATION_MS });
    await expect(shown(page, second.description)).toHaveCount(0);

    const region = await withdrawnRegion(page);
    await expect(region.getByRole('paragraph')).toHaveText([
      formatCount(before + 2),
      sentence('overview.withdrawnEventsNote'),
    ]);
    await expect(region).not.toContainText(player.name);
    await expect(region).not.toContainText(written.eventType.name);

    const journal = await journalOfDay(page, day);
    const exportedAfter = await exportOfDay(page, day);
    for (const text of [journal, exportedAfter]) {
      for (const event of written.events) {
        expect(text).not.toContain(event.description);
        expect(text).not.toContain(event.sourceTitle);
      }
      expect(text).not.toContain(player.name);
      expect(text).not.toContain(DETAIL);
    }
    expect(withdrawals(journal)).toBe(withdrawals(journalBefore) + 2);
    expect(withdrawals(exportedAfter)).toBe(withdrawals(exported) + 2);
  });
});
