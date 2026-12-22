import { expect, test } from './fixtures/test';

import type { InstanceAnswer } from './fixtures/instances';
import type { Locator, Page } from '@playwright/test';

// The per-caller scenario of this journey: a player of its own and two entries about him,
// at the last instant of an owner's day and at the first instant of the next one.
const OWN_JOURNAL_ENTRIES = 'own-journal-entries';

type Written = InstanceAnswer<typeof OWN_JOURNAL_ENTRIES>;

/** What the two entries of the instance say happened, built from their player's live name. */
const lateText = (written: Written): string =>
  `You entered the birthday of ${written.player.name}.`;
const earlyText = (written: Written): string =>
  `You changed the birthday of ${written.player.name}.`;

/** The entries of the list that name the player of the instance, in the order shown. */
const entriesOf = (page: Page, written: Written): Locator =>
  page
    .getByRole('list', { name: 'Journal entries' })
    .getByRole('listitem')
    .filter({ hasText: written.player.name });

/**
 * Applies the filter of the journal: a category, and the first and last days of a period;
 * then waits for the address of that period, before which the form still shows, and would
 * restore, what the address before it applied.
 */
async function filter(
  page: Page,
  { category, from, to }: Readonly<{ category: string; from: string; to: string }>,
): Promise<void> {
  await page.getByRole('combobox', { name: 'Category' }).selectOption({ label: category });
  await page.getByLabel('First day').fill(from);
  await page.getByLabel('Last day').fill(to);
  await page.getByRole('button', { name: 'Show the entries' }).click();
  await expect(page).toHaveURL(new RegExp(`[?&]from=${from}&to=${to}(?:&|$)`, 'u'));
}

// The journal of one run is finite: the server starts empty and each journey writes a few
// entries, which a run of every journey holds in a few pages of `display.listPageSize`.
// A list that goes on past this many pages has a pager that never ends.
const MAX_PAGES = 20;

/**
 * The texts of the entries that name the player of the instance, from the page shown to
 * the last page of the list, followed through its "Next page" link: the oldest entries of
 * a period are at its end, whatever the number of entries that the run has written.
 */
async function entryTextsToTheLastPage(page: Page, written: Written): Promise<string[]> {
  const list = page.getByRole('list', { name: 'Journal entries' });
  const nextLink = page
    .getByRole('navigation', { name: 'Pages of the journal' })
    .getByRole('link', { name: 'Next page' });
  const texts: string[] = [];
  for (let shown = 1; shown <= MAX_PAGES; shown += 1) {
    await expect(list).toBeVisible();
    texts.push(...(await entriesOf(page, written).allInnerTexts()));
    if ((await nextLink.count()) === 0) {
      return texts;
    }
    const next = new URL((await nextLink.getAttribute('href')) ?? '', page.url()).href;
    await nextLink.click();
    await expect(page).toHaveURL(next);
  }
  throw new Error(`The journal shows more than ${String(MAX_PAGES)} pages of one period.`);
}

test.describe('Activity journal', () => {
  test('[IHM-38] [TRV-42] [TRV-24] lists the entries of a period newest first, in the owner zone named once at the top, each in plain words with its level, filtered by category, and links to the item', async ({
    page,
    instance,
  }) => {
    const written = await instance.seed(OWN_JOURNAL_ENTRIES);
    await page.goto('/journal');
    await expect(page.getByRole('heading', { level: 1, name: 'Activity journal' })).toBeVisible();
    await expect(page.getByText(/^Times in .+ time$/u)).toHaveCount(1);

    await filter(page, { category: 'Your action', from: written.firstDay, to: written.secondDay });

    await expect(page).toHaveURL(
      new RegExp(`[?&]category=user_action&from=${written.firstDay}&to=${written.secondDay}`, 'u'),
    );
    const entries = entriesOf(page, written);
    await expect(entries).toHaveText([
      new RegExp(earlyText(written), 'u'),
      new RegExp(lateText(written), 'u'),
    ]);
    for (const [entry, time] of [
      [entries.first(), ', 00:00'],
      [entries.last(), ', 23:59'],
    ] as const) {
      await expect(entry).toContainText(time);
      await expect(entry).toContainText('Info');
      await expect(entry).toContainText('Your action');
      await expect(entry).toContainText('What to do: nothing.');
    }

    await filter(page, { category: 'Your action', from: written.firstDay, to: written.firstDay });
    await expect(entries).toHaveText([new RegExp(lateText(written), 'u')]);

    await filter(page, { category: 'Incident', from: written.firstDay, to: written.secondDay });
    await expect(entries).toHaveCount(0);

    // A period without its last day runs to now: it holds every entry that the run has
    // written since the second day, newest first, and ends with the entries of that day.
    await filter(page, { category: 'All categories', from: written.secondDay, to: '' });
    const shown = await entryTextsToTheLastPage(page, written);
    expect(shown.filter((text) => text.includes(earlyText(written)))).toHaveLength(1);
    expect(shown.filter((text) => text.includes(lateText(written)))).toHaveLength(0);

    // The two days of the instance hold its own entries, and those of the other instances
    // of this journey alone: one page.
    await filter(page, { category: 'Your action', from: written.firstDay, to: written.secondDay });
    const early = entries.filter({ hasText: earlyText(written) });
    await early.getByRole('link', { name: 'Open the item concerned' }).click();
    await expect(page).toHaveURL(new RegExp(`/players/${written.player.id}$`, 'u'));
  });

  test('[TRV-24] exports the filtered period with its instants in the owner zone and its numbers with a decimal point, and asks for both days before', async ({
    page,
    instance,
  }) => {
    const written = await instance.seed(OWN_JOURNAL_ENTRIES);
    await page.goto('/journal');
    const exportButton = page.getByRole('button', { name: 'Export this period' });
    await expect(exportButton).toBeDisabled();
    await expect(
      page.getByText('Choose the first and the last day of the period to export it.'),
    ).toBeVisible();

    await page.getByLabel('First day').fill(written.firstDay);
    await page.getByLabel('Last day').fill(written.secondDay);
    await page.getByRole('checkbox', { name: 'Show the technical details' }).check();
    await page.getByRole('button', { name: 'Show the entries' }).click();

    const early = entriesOf(page, written).filter({ hasText: earlyText(written) });
    await expect(early.getByRole('definition')).toHaveText(['birthday-change', '1,250.5']);
    const exportLink = page.getByRole('link', { name: 'Export this period' });
    await expect(exportLink).toHaveAttribute(
      'href',
      `/api/exports/journal?from=${written.firstDay}&to=${written.secondDay}&details=1`,
    );
    const href = await exportLink.getAttribute('href');
    const answer = await page.request.get(href ?? '');
    expect(answer.headers()['content-type']).toBe('text/plain; charset=utf-8');
    const text = await answer.text();
    expect(text).toMatch(
      new RegExp(String.raw`, 23:59 .+ time · Info · Your action\n${lateText(written)}`, 'u'),
    );
    expect(text).toMatch(
      new RegExp(
        String.raw`, 00:00 .+ time · Info · Your action\n${earlyText(written)}.*\n {2}operation: birthday-change\n {2}durationMs: 1250\.5`,
        'u',
      ),
    );
  });

  test('[IHM-38] opens one entry by its address, its technical details on demand, and says when the entry does not exist', async ({
    page,
    instance,
  }) => {
    const written = await instance.seed(OWN_JOURNAL_ENTRIES);
    await page.goto(`/journal?entry=${String(written.earlyEntry.id)}`);

    await expect(page.getByText(earlyText(written), { exact: false })).toBeVisible();
    await expect(page.getByText(lateText(written), { exact: false })).toHaveCount(0);
    await expect(page.getByRole('definition')).toHaveCount(0);

    await page.getByRole('link', { name: 'Show the technical details' }).click();

    await expect(page.getByRole('definition')).toHaveText(['birthday-change', '1,250.5']);
    await expect(page.getByRole('link', { name: 'Show the technical details' })).toHaveCount(0);

    await page.goto('/journal?entry=abc');
    await expect(
      page.getByRole('heading', { level: 1, name: 'This item no longer exists' }),
    ).toBeVisible();
  });
});
