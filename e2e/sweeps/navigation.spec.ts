import { expect, test } from '../fixtures/sweep-test';
import { mentionsOf, objectsIn, turnPage } from './assert-links';
import { visit } from './crawl';
import { LOT_1_ROUTES } from './routes';

import type { CitedObject, Mentions } from './assert-links';
import type { Lot1Route, ObjectRoute, Seed } from './routes';
import type { Locator, Page } from '@playwright/test';

// The accessibility watch reads the parameters screen, the longest, several times in its test:
// three times Playwright's thirty seconds.
const ROUTE_TEST_MS = 90_000;
// A list that goes on past this many pages has a pager that never ends.
const MAX_PAGES = 20;
// A window low enough that every screen that names an object scrolls, on both devices.
const LOW_WINDOW = 360;

type RouteName = Lot1Route['name'];
type Kind = CitedObject['kind'];

/**
 * The screens that act on one object or show one side of it, by the kind of that object: its
 * own name says where the owner is and is not judged there. Every other object that they name is.
 */
const OWN_OBJECT: Partial<Record<RouteName, Kind>> = {
  player: 'player',
  editPlayer: 'player',
  deletePlayerData: 'player',
  request: 'request',
  typeSheet: 'type',
  editTypeSheet: 'type',
  validateType: 'type',
  splitType: 'type',
  eventsToReview: 'type',
  generalTrend: 'type',
};

/** A list narrowed to an object of the test, and the kinds of object that it then names. */
type NarrowedList = Readonly<{
  names: readonly Kind[];
  address: (seed: Seed) => Promise<string>;
}>;

/** The lists, which seed nothing by themselves and show the test's object among others. */
const LISTS: Partial<Record<RouteName, NarrowedList>> = {
  players: {
    names: ['player'],
    address: async (seed) => {
      const { player } = await seed('own-player-with-cases');
      return `/players?status=paused&q=${encodeURIComponent(player.name)}`;
    },
  },
  profiles: {
    names: ['player', 'type'],
    address: async (seed) => {
      const { player } = await seed('own-player-with-cases');
      return `/profiles?player=${player.id}`;
    },
  },
  types: {
    names: ['type'],
    address: async (seed) => {
      await seed('own-player-with-cases');
      return '/types';
    },
  },
  backtestRequests: {
    names: ['player', 'request'],
    address: async (seed) => {
      await seed('own-request-to-do');
      return '/backtests';
    },
  },
  journal: {
    names: ['player'],
    address: async (seed) => {
      const { firstDay, secondDay } = await seed('own-journal-entries');
      return `/journal?category=user_action&from=${firstDay}&to=${secondDay}`;
    },
  },
};

/** Turns the pages of the list shown until an item names `name`. */
async function pageTo(page: Page, name: string): Promise<void> {
  const items = page.getByRole('main').getByRole('listitem');
  for (let shown = 1; shown <= MAX_PAGES; shown += 1) {
    await expect(items.first()).toBeVisible();
    if ((await items.filter({ hasText: name }).count()) > 0) {
      return;
    }
    if ((await turnPage(page)) === null) {
      break;
    }
  }
  throw new Error(`No page of ${page.url()} names ${name}.`);
}

/** The objects that a screen is judged on, and the names that it must hold at least once. */
type Opened = Readonly<{ judged: readonly CitedObject[]; required: readonly string[] }>;

/**
 * Opens `route` on the object that it seeds, or, for a list, narrowed to an object of the
 * test, on the page that shows it.
 */
async function open(page: Page, seed: Seed, route: Lot1Route | ObjectRoute): Promise<Opened> {
  const seeded: CitedObject[] = [];
  const keepingSeed: Seed = async (name) => {
    const answer = await seed(name);
    seeded.push(...objectsIn(answer));
    return answer;
  };
  const list = 'seededAddress' in route ? undefined : LISTS[route.name];
  if (list === undefined) {
    await visit(page, keepingSeed, route);
    return { judged: seeded.filter(({ kind }) => kind !== OWN_OBJECT[route.name]), required: [] };
  }
  await visit(page, keepingSeed, { ...route, address: await list.address(keepingSeed) });
  const required = seeded.filter(({ kind }) => list.names.includes(kind)).map(({ name }) => name);
  for (const name of required) {
    await pageTo(page, name);
  }
  return { judged: seeded, required };
}

/** Judges the mentions of `judged` on the screen shown, and counts them in the report of the test. */
async function judgeScreen(page: Page, judged: readonly CitedObject[]): Promise<Mentions> {
  const mentions = await mentionsOf(page, judged);
  test.info().annotations.push({
    type: 'mentions',
    description: `${String(mentions.met.length)} at ${page.url()}`,
  });
  return mentions;
}

test.describe('the objects that a Lot 1 screen names', () => {
  test.describe.configure({ timeout: ROUTE_TEST_MS });

  for (const route of LOT_1_ROUTES) {
    test(`[IHM-17] leads from each player, type and request named at ${route.address}, "${route.heading}", to a screen`, async ({
      page,
      instance,
    }) => {
      const { judged, required } = await open(page, instance.seed, route);

      const { met, leadNowhere } = await judgeScreen(page, judged);

      expect(leadNowhere).toStrictEqual([]);
      expect(met).toStrictEqual(expect.arrayContaining([...required]));
    });
  }

  test('[IHM-17] leads from the type and the imported request that the page of a player names to their screens', async ({
    page,
    instance,
  }) => {
    const { player, eventType, request } = await instance.seed('own-profiled-player');
    await visit(page, instance.seed, {
      name: 'player',
      heading: 'Player page',
      address: `/players/${player.id}`,
    });

    const { met, leadNowhere } = await judgeScreen(page, objectsIn({ eventType, request }));

    expect(leadNowhere).toStrictEqual([]);
    expect(met).toStrictEqual(expect.arrayContaining([eventType.name, request.reference]));
  });

  test('[IHM-17] leads from the type that the page of a request names to its sheet', async ({
    page,
    instance,
  }) => {
    const { request, eventType } = await instance.seed('own-bereavement-request-to-do');
    await visit(page, instance.seed, {
      name: 'request',
      heading: 'Request',
      address: `/backtests/${String(request.id)}`,
    });

    const { met, leadNowhere } = await judgeScreen(page, objectsIn({ eventType }));

    expect(leadNowhere).toStrictEqual([]);
    expect(met).toContain(eventType.name);
  });

  test('[IHM-17] [IHM-38] leads from a journal entry shown alone to the page of its player', async ({
    page,
    instance,
  }) => {
    const { player, lateEntry } = await instance.seed('own-journal-entries');
    await visit(page, instance.seed, {
      name: 'journal',
      heading: 'Activity journal',
      address: `/journal?entry=${String(lateEntry.id)}`,
    });

    await expect(
      page.getByRole('main').getByRole('link', { name: 'Open the item concerned' }),
    ).toHaveAttribute('href', `/players/${player.id}`);
  });

  test('[IHM-17] [IHM-26] opens a listed request from the item that names it', async ({
    page,
    instance,
  }) => {
    const { player, request } = await instance.seed('own-request-to-do');
    await visit(page, instance.seed, {
      name: 'backtestRequests',
      heading: 'Backtest requests',
      address: '/backtests',
    });
    await pageTo(page, request.reference);

    await expect(
      page
        .getByRole('listitem')
        .filter({ hasText: request.reference })
        .getByRole('link', { name: player.name, exact: true }),
    ).toHaveAttribute('href', `/backtests/${String(request.id)}`);
  });
});

/** A way from a screen to an object that it names: the link, and the addresses it may lead to. */
type Trip = Readonly<{
  from: Lot1Route;
  link: (main: Locator) => Locator;
  targets: readonly string[];
}>;

/** One trip per kind of object, and the first-level heading of the object's screen. */
const TRIPS: readonly Readonly<{
  title: string;
  heading: string;
  plan: (seed: Seed) => Promise<Trip>;
}>[] = [
  {
    title: 'a player from the page of an event',
    heading: 'Player page',
    plan: async (seed) => {
      const { player, event } = await seed('own-profiled-player');
      return {
        from: { name: 'event', heading: 'Event page', address: `/events/${String(event.id)}` },
        link: (main) => main.getByRole('link', { name: player.name, exact: true }),
        targets: [`/players/${player.id}`],
      };
    },
  },
  {
    title: 'a type from the page of an event',
    heading: 'Type sheet',
    plan: async (seed) => {
      const { eventType, event } = await seed('own-profiled-player');
      return {
        from: { name: 'event', heading: 'Event page', address: `/events/${String(event.id)}` },
        link: (main) => main.getByRole('link', { name: eventType.name, exact: true }),
        targets: [`/types/${eventType.id}`],
      };
    },
  },
  {
    title: 'an event from the page of its player',
    heading: 'Event page',
    plan: async (seed) => {
      const { player, eventType, event } = await seed('own-profiled-player');
      return {
        from: { name: 'player', heading: 'Player page', address: `/players/${player.id}` },
        // The events block names an event by its type, beside the date of the event.
        link: (main) =>
          main
            .getByRole('listitem')
            .filter({ hasText: 'Reference date' })
            .getByRole('link', { name: eventType.name, exact: true }),
        targets: [`/events/${String(event.id)}`],
      };
    },
  },
  {
    title: 'a case from the detail of its profile',
    heading: 'Case detail',
    plan: async (seed) => {
      const { player, eventType, cases } = await seed('own-player-with-cases');
      return {
        from: {
          name: 'profile',
          heading: 'Profile detail',
          address: `/players/${player.id}/profiles/${eventType.id}`,
        },
        link: (main) => main.getByRole('link', { name: 'Open the case' }).first(),
        targets: cases.map(({ id }) => `/cases/${String(id)}`),
      };
    },
  },
  {
    title: 'a request from the page of its player',
    heading: 'Request',
    plan: async (seed) => {
      const { player, request } = await seed('own-request-to-do');
      return {
        from: { name: 'player', heading: 'Player page', address: `/players/${player.id}` },
        link: (main) => main.getByRole('link', { name: request.reference, exact: true }).first(),
        targets: [`/backtests/${String(request.id)}`],
      };
    },
  },
];

const scrollPosition = async (page: Page): Promise<number> =>
  page.evaluate(() => Math.round(globalThis.scrollY));

/** Lowers the window of `page`, which shows a screen, as wide as the device has it. */
async function lowerWindow(page: Page): Promise<void> {
  const width = await page.evaluate(() => globalThis.innerWidth);
  await page.setViewportSize({ width, height: LOW_WINDOW });
}

test.describe('an object opened, then left by going back', () => {
  test.describe.configure({ timeout: ROUTE_TEST_MS });

  for (const { title, heading, plan } of TRIPS) {
    test(`[IHM-17] opens ${title}, and goes back to the same place of that screen`, async ({
      page,
      instance,
    }) => {
      const { from, link, targets } = await plan(instance.seed);
      await visit(page, instance.seed, from);
      await lowerWindow(page);
      const followed = link(page.getByRole('main'));
      await followed.evaluate((element) => {
        element.scrollIntoView({ block: 'start' });
      });
      const left = await scrollPosition(page);
      expect(left).toBeGreaterThan(0);
      const target = (await followed.getAttribute('href')) ?? '';
      expect(targets).toContain(target);

      await followed.click();

      await expect(page).toHaveURL(target);
      await expect(page.getByRole('heading', { level: 1 })).toHaveAccessibleName(heading);

      await page.goBack();

      await expect(page).toHaveURL(from.address);
      await expect(page.getByRole('heading', { level: 1 })).toHaveAccessibleName(from.heading);
      await expect.poll(async () => scrollPosition(page)).toBe(left);
    });
  }
});

// Small documents, each served at the address of Help unless it says another, whose names the
// rule must tell apart.
const HELP = '/help';
const SAMPLE_OBJECT: CitedObject = { kind: 'player', name: 'Orson Tillbury' };
const REQUEST_LINK = '<a href="/backtests/31">Open the request</a>';

type Sample = Readonly<{ where: string; main: string; address?: string }>;

const LEADING_NOWHERE: readonly (Sample & Readonly<{ text: string }>)[] = [
  { where: 'a paragraph', main: '<p>About Orson Tillbury.</p>', text: 'About Orson Tillbury.' },
  {
    where: 'a paragraph whose link says something else',
    main: `<p>About Orson Tillbury. ${REQUEST_LINK}</p>`,
    text: 'About Orson Tillbury. Open the request',
  },
  {
    where: 'a row of facts without a link',
    main: '<dl><dt>Player</dt><dd>Orson Tillbury</dd></dl>',
    text: 'Orson Tillbury',
  },
  {
    where: 'a row of facts of a card that holds a link elsewhere',
    main: `<section aria-label="Card"><dl><dt>Player</dt><dd>Orson Tillbury</dd></dl>${REQUEST_LINK}</section>`,
    text: 'Orson Tillbury',
  },
  {
    where: 'an item whose only link goes to a list',
    main: '<ul><li>Orson Tillbury <a href="/backtests">See every request</a></li></ul>',
    text: 'Orson Tillbury See every request',
  },
  {
    where: 'an item whose only link goes to a screen without an object',
    main: '<ul><li>Orson Tillbury <a href="/players/new">Add a player</a></li></ul>',
    text: 'Orson Tillbury Add a player',
  },
  {
    where: 'an item whose only link goes to another site',
    main: '<ul><li>Orson Tillbury <a href="https://news.example.com/players/7">Read it</a></li></ul>',
    text: 'Orson Tillbury Read it',
  },
  {
    where: 'an item whose only link goes to a part of the page',
    main: '<ul><li>Orson Tillbury <a href="#top">Go to the top</a></li></ul>',
    text: 'Orson Tillbury Go to the top',
  },
  {
    where: 'a paragraph right before an element',
    main: '<p>Orson Tillbury<span>Paused</span></p>',
    text: 'Orson TillburyPaused',
  },
  {
    where: 'a paragraph right after an element',
    main: '<p><span>Player</span>Orson Tillbury</p>',
    text: 'PlayerOrson Tillbury',
  },
  {
    where: 'a paragraph that writes a part of it in an element',
    main: '<p>Orson <b>Tillbury</b></p>',
    text: 'Orson Tillbury',
  },
  {
    where: 'a paragraph that React writes in two pieces',
    main: '<p>Orson<!-- --> Tillbury</p>',
    text: 'Orson Tillbury',
  },
  {
    where: 'a paragraph beside the prompt of a request',
    address: '/backtests/31',
    main: '<p>Orson Tillbury</p><pre id="request-prompt">Search the news.</pre>',
    text: 'Orson Tillbury',
  },
  {
    where: 'a sentence of the journal that no entry shown alone holds',
    address: '/journal',
    main: '<p>You paused Orson Tillbury.</p><a href="/players/7">Open the item concerned</a>',
    text: 'You paused Orson Tillbury.',
  },
  {
    where: 'a paragraph of the profiles that is not their count',
    address: '/profiles?player=7',
    main: '<p>The profiles of "Orson Tillbury"</p>',
    text: 'The profiles of "Orson Tillbury"',
  },
];

const LEADING_TO_A_SCREEN: readonly Sample[] = [
  { where: 'a link', main: '<p>About <a href="/players/7">Orson Tillbury</a>.</p>' },
  { where: 'an item with a link', main: `<ul><li>Orson Tillbury ${REQUEST_LINK}</li></ul>` },
  {
    where: 'an article with a link',
    main: `<article><h2>Orson Tillbury</h2>${REQUEST_LINK}</article>`,
  },
  {
    where: 'a row of facts inside an item with a link',
    main: `<ul><li><dl><dt>Player</dt><dd>Orson Tillbury</dd></dl>${REQUEST_LINK}</li></ul>`,
  },
  {
    where: 'an inner list of an item with a link',
    main: `<ul><li><ul><li>Orson Tillbury</li></ul>${REQUEST_LINK}</li></ul>`,
  },
];

const LEFT_OUT: readonly Sample[] = [
  { where: 'the title of the screen', main: '<h1>Orson Tillbury</h1>' },
  {
    where: 'a choice of a form',
    main: '<label>Player <select><option>Orson Tillbury</option></select></label>',
  },
  {
    where: 'a confirmation',
    main: '<p>Shown</p><dialog open aria-label="Withdraw"><p>Withdraw Orson Tillbury?</p></dialog>',
  },
  { where: 'a longer name', main: '<p>The Orson Tillburys</p>' },
  { where: 'a text that the screen hides', main: '<p>Shown</p><p hidden>Orson Tillbury</p>' },
  {
    where: 'a closed disclosure',
    main: '<details><summary>Earlier versions</summary><p>Orson Tillbury</p></details>',
  },
  {
    where: 'the prompt of a request',
    address: '/backtests/31',
    main: '<pre id="request-prompt">Search the news on Orson Tillbury.</pre>',
  },
  {
    where: 'the sentence of a journal entry shown alone',
    address: '/journal?entry=4',
    main: '<p>You paused Orson Tillbury.</p><a href="/players/7">Open the item concerned</a>',
  },
  {
    where: 'the count of the profiles kept',
    address: '/profiles?player=7',
    main: '<p>1 "Orson Tillbury" profile of 12</p>',
  },
];

/** Shows, at `address` whatever its query, a document whose `<main>` holds `main`. */
async function show(page: Page, main: string, address = HELP): Promise<void> {
  const [path] = address.split('?', 1);
  await page.route(
    ({ pathname }) => pathname === path,
    async (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><html lang="en"><head><title>Sample</title></head><body><main>${main}</main></body></html>`,
      }),
  );
  await page.goto(address);
}

test.describe('the rule on the names', () => {
  for (const { where, main, address, text } of LEADING_NOWHERE) {
    test(`[IHM-17] returns a name in ${where}`, async ({ page }) => {
      await show(page, main, address);

      expect(await mentionsOf(page, [SAMPLE_OBJECT])).toStrictEqual({
        met: [SAMPLE_OBJECT.name],
        leadNowhere: [text],
      });
    });
  }

  for (const { where, main, address } of LEADING_TO_A_SCREEN) {
    test(`[IHM-17] accepts a name in ${where}`, async ({ page }) => {
      await show(page, main, address);

      expect(await mentionsOf(page, [SAMPLE_OBJECT])).toStrictEqual({
        met: [SAMPLE_OBJECT.name],
        leadNowhere: [],
      });
    });
  }

  for (const { where, main, address } of LEFT_OUT) {
    test(`[IHM-17] leaves out ${where}`, async ({ page }) => {
      await show(page, main, address);

      expect(await mentionsOf(page, [SAMPLE_OBJECT])).toStrictEqual({ met: [], leadNowhere: [] });
    });
  }
});

test.describe('the move to the next page', () => {
  // The list comes after the rest of the screen, as a streamed one does.
  const LATE_LIST = `<p>Loading</p><script>
    setTimeout(() => {
      document.querySelector('main').innerHTML =
        '<ul><li>Orson Tillbury</li></ul><a href="${HELP}?page=2">Next page</a>';
    }, 1000);
  </script>`;

  test('[IHM-18] follows the link of a list that arrives after its screen', async ({ page }) => {
    await show(page, LATE_LIST);

    expect(await turnPage(page)).toBe(new URL(`${HELP}?page=2`, page.url()).href);
  });

  test('[IHM-18] finds no next page on the last one', async ({ page }) => {
    await show(page, '<ul><li>Orson Tillbury</li></ul><a href="/help">Previous page</a>');

    expect(await turnPage(page)).toBeNull();
  });
});
