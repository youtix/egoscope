import { instanceKey, seedInstance } from '../fixtures/instances';
import { expect, test } from '../fixtures/test';
import { turnPage } from './assert-links';

import type { InstanceAnswer } from '../fixtures/instances';
import type { APIRequestContext, Locator, Page } from '@playwright/test';

// The scenario that sets the page size of the lists to ten for the whole server, and writes
// eleven active players, each with a request to do. Other sweeps add rows while these tests
// run: a page of ten stays one, but the rows that it holds may change between two reads.
const WORLD = 'interface-lot1-world';
const PAGE_SIZE = 10;
const WORLD_PLAYERS = [
  'Aldous Wickfen',
  'Benno Farrowdale',
  'Caspar Thornmere',
  'Dunstan Pellwick',
  'Edric Larkmoor',
  'Fenwick Stonebeck',
  'Garrick Oldwater',
  'Hollis Crowmere',
  'Isidor Windholt',
  'Jorvik Marshgrove',
  'Kester Eldenbrook',
];
// How many instances of two journal entries fill more than one page.
const JOURNAL_INSTANCES = 6;
// A list that goes on past this many pages has a pager that never ends.
const MAX_PAGES = 20;

type JournalInstance = InstanceAnswer<'own-journal-entries'>;

/** The items of the list named `label` on the page shown. */
const itemsOf = (page: Page, label: string): Locator =>
  page.getByRole('main').getByRole('list', { name: label, exact: true }).getByRole('listitem');

/**
 * What `texts` finds, from the page shown to the last one. A row added meanwhile at the head of
 * a list moves the others down, so none is missed.
 */
async function textsToTheLastPage(page: Page, texts: Locator): Promise<readonly string[]> {
  const found: string[] = [];
  for (let shown = 1; shown <= MAX_PAGES; shown += 1) {
    await expect(texts.first()).toBeVisible();
    found.push(...(await texts.allInnerTexts()));
    if ((await turnPage(page)) === null) {
      return found;
    }
  }
  throw new Error(`The list at ${page.url()} shows more than ${String(MAX_PAGES)} pages.`);
}

/** Writes the entries of as many instances as pass one page, under keys derived from `key`. */
async function seedJournal(
  request: APIRequestContext,
  key: string,
): Promise<readonly JournalInstance[]> {
  const written: JournalInstance[] = [];
  for (let index = 0; index < JOURNAL_INSTANCES; index += 1) {
    const own = instanceKey({ testId: key, retry: index });
    written.push(await seedInstance(request, own, 'own-journal-entries'));
  }
  return written;
}

/** Follows "Next page", which the list must have. */
async function openNextPage(page: Page): Promise<void> {
  expect(await turnPage(page), `No next page at ${page.url()}`).not.toBeNull();
}

/** Opens the first item of the list named `label`, and gives the address that it led to. */
async function openFirstItem(page: Page, label: string): Promise<string> {
  const link = itemsOf(page, label).first().getByRole('link').first();
  const target = (await link.getAttribute('href')) ?? '';
  await link.click();
  await expect(page).toHaveURL(target);
  return target;
}

/** The types of each status as the screen shows them at one moment: the number written, and the items. */
const typeGroups = async (page: Page) =>
  page
    .getByRole('main')
    .getByRole('region')
    .evaluateAll((regions) =>
      regions.map((region) => ({
        status: region.querySelector('h2')?.textContent,
        count: region.querySelector('p')?.textContent,
        types: [...region.querySelectorAll(':scope li h3')].map((name) => name.textContent),
      })),
    );

test.describe('the lists of the Lot 1 screens', () => {
  // Once for the file, in the time of its own that this hook has: the first seed writes the world.
  test.beforeAll(async ({ request }) => {
    const answer = await request.post('/api/test/seed', { data: { scenarios: [WORLD] } });
    expect(answer.ok()).toBe(true);
  });

  test.describe('the long lists, ten items a page', () => {
    test('[IHM-18] [IHM-21] shows ten players, all active without a choice, and the next ones on request with the status kept', async ({
      page,
    }) => {
      const status = page.getByRole('combobox', { name: 'Status' });
      const items = itemsOf(page, 'Players');
      const active = items.filter({
        has: page.getByRole('definition').filter({ hasText: /^Active$/u }),
      });
      await page.goto('/players');

      await expect(status).toHaveValue('active');
      await expect(items).toHaveCount(PAGE_SIZE);
      await expect(active).toHaveCount(PAGE_SIZE);

      await openNextPage(page);

      await expect(page).toHaveURL(/[?&]status=active&(?:.*&)?page=2$/u);
      await expect(status).toHaveValue('active');
      await expect(active.first()).toBeVisible();
      await expect(items).toHaveCount(await active.count());
    });

    test('[IHM-18] [IHM-21] reaches every active player from page to page', async ({ page }) => {
      await page.goto('/players');

      expect(
        await textsToTheLastPage(page, itemsOf(page, 'Players').getByRole('heading')),
      ).toStrictEqual(expect.arrayContaining(WORLD_PLAYERS));
    });

    test('[IHM-18] shows ten requests to do without a choice, and the next ones on request with the status kept', async ({
      page,
    }) => {
      const status = page.getByRole('combobox', { name: 'Status' });
      const items = itemsOf(page, 'Backtest requests');
      await page.goto('/backtests');

      await expect(status).toHaveValue('to_do');
      await expect(items).toHaveCount(PAGE_SIZE);

      await openNextPage(page);

      await expect(page).toHaveURL(/[?&]status=to_do&page=2$/u);
      await expect(status).toHaveValue('to_do');
      await expect(items.first()).toBeVisible();
    });

    test('[IHM-18] reaches every request to do from page to page', async ({ page }) => {
      await page.goto('/backtests');

      expect(
        await textsToTheLastPage(page, itemsOf(page, 'Backtest requests').getByRole('heading')),
      ).toStrictEqual(expect.arrayContaining(WORLD_PLAYERS));
    });

    test('[IHM-18] [IHM-38] shows ten journal entries of a category and a period, and the next ones on request with both kept', async ({
      page,
      request,
      instance,
    }) => {
      const written = await seedJournal(request, instance.key);
      const from = written[0]?.firstDay ?? '';
      const to = written.at(-1)?.secondDay ?? '';
      const filter = `category=user_action&from=${from}&to=${to}`;
      const items = itemsOf(page, 'Journal entries');
      const filterForm = page.getByRole('main').getByRole('search');
      await page.goto(`/journal?${filter}`);

      await expect(items).toHaveCount(PAGE_SIZE);
      await expect(items.filter({ hasText: 'Your action' })).toHaveCount(PAGE_SIZE);
      const firstPage = await items.allInnerTexts();

      await openNextPage(page);

      await expect(page).toHaveURL(new RegExp(`[?&]${filter}&`, 'u'));
      await expect(filterForm.getByRole('combobox', { name: 'Category' })).toHaveValue(
        'user_action',
      );
      await expect(filterForm.getByLabel('First day')).toHaveValue(from);
      await expect(filterForm.getByLabel('Last day')).toHaveValue(to);
      await expect(items.first()).toBeVisible();
      const secondPage = await items.allInnerTexts();
      expect(secondPage.filter((text) => !text.includes('Your action'))).toStrictEqual([]);
      expect(secondPage.filter((text) => firstPage.includes(text))).toStrictEqual([]);

      const all = [...firstPage, ...(await textsToTheLastPage(page, items))];
      for (const { player } of written) {
        for (const action of ['entered', 'changed']) {
          const sentence = `You ${action} the birthday of ${player.name}.`;
          expect(all.filter((text) => text.includes(sentence))).toHaveLength(1);
        }
      }
    });
  });

  test.describe('an object opened from the second page', () => {
    for (const { path, label, status, heading } of [
      { path: '/players', label: 'Players', status: 'active', heading: 'Player page' },
      { path: '/backtests', label: 'Backtest requests', status: 'to_do', heading: 'Request' },
    ]) {
      test(`[IHM-17] [IHM-18] goes back to the second page of ${path} with its filter`, async ({
        page,
      }) => {
        const title = page.getByRole('heading', { level: 1 });
        const pages = page.getByRole('navigation', { name: /^Pages of the /u });
        await page.goto(path);
        await openNextPage(page);
        const secondPage = page.url();
        await expect(pages.getByText('Page 2', { exact: true })).toBeVisible();

        const target = await openFirstItem(page, label);

        expect(target).toMatch(new RegExp(String.raw`^${path}/[\da-f-]+$`, 'u'));
        await expect(title).toHaveAccessibleName(heading);

        await page.goBack();

        await expect(page).toHaveURL(secondPage);
        await expect(title).toHaveAccessibleName(label);
        await expect(pages.getByText('Page 2', { exact: true })).toBeVisible();
        await expect(page.getByRole('combobox', { name: 'Status' })).toHaveValue(status);
        await expect(itemsOf(page, label).first()).toBeVisible();
      });
    }
  });

  test.describe('the search and the choices of a list', () => {
    test('[IHM-18] finds a player by the name in capitals, among those of the status chosen', async ({
      page,
      instance,
    }) => {
      const { player } = await instance.seed('own-player-with-cases');
      await page.goto('/players');

      await page.getByRole('combobox', { name: 'Status' }).selectOption({ label: 'Paused' });
      await page.getByRole('searchbox', { name: 'Search by name' }).fill(player.name.toUpperCase());
      await page.getByRole('button', { name: 'Show the players' }).click();

      await expect(page).toHaveURL(/[?&]status=paused(?:&|$)/u);
      await expect(itemsOf(page, 'Players')).toHaveCount(1);
      await expect(
        itemsOf(page, 'Players').getByRole('link', { name: player.name, exact: true }),
      ).toHaveAttribute('href', `/players/${player.id}`);
    });

    test('[IHM-18] keeps the profiles of the player chosen alone', async ({ page, instance }) => {
      const { player, eventType } = await instance.seed('own-player-with-cases');
      const choice = page.getByRole('combobox', { name: 'Player' });
      await page.goto('/profiles');

      await choice.selectOption({ label: player.name });
      await page.getByRole('button', { name: 'Show the profiles' }).click();

      await expect(page).toHaveURL(new RegExp(`[?&]player=${player.id}(?:&|$)`, 'u'));
      await expect(choice).toHaveValue(player.id);
      const profiles = itemsOf(page, 'Profiles');
      await expect(profiles.filter({ hasText: eventType.name })).toHaveCount(1);
      await expect(profiles.filter({ hasNotText: player.name })).toHaveCount(0);
    });

    test('[IHM-18] [TAX-10] groups the types by status, each with the number of types that it shows', async ({
      page,
      instance,
    }) => {
      const { eventType } = await instance.seed('own-player-with-cases');
      await page.goto('/types');
      await expect(page.getByRole('region', { name: 'Withdrawn' })).toBeVisible();

      const groups = await typeGroups(page);

      expect(groups.map(({ status }) => status)).toStrictEqual([
        'Validated',
        'Proposed',
        'Rejected',
        'Withdrawn',
      ]);
      for (const { count, types } of groups) {
        expect(count).toMatch(new RegExp(`^${String(types.length)} types?$`, 'u'));
      }
      const typesOf = (name: string) => groups.find(({ status }) => status === name)?.types;
      expect(typesOf('Validated')).toContain(eventType.name);
      expect(typesOf('Rejected')).toContain('Pregame outfit');
      expect(typesOf('Withdrawn')).toContain('Team travel delay');
    });
  });
});
