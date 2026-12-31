import { expect, test } from '../fixtures/sweep-test';
import {
  emptyStates,
  formsOffline,
  NO_CALENDAR_CASE_REASON,
  NO_CASE_YET,
  OFFLINE_REASON,
  visitWhole,
} from './assert-states';
import { LOT_1_ROUTES } from './routes';

import type { Lot1Route } from './routes';
import type { Page } from '@playwright/test';

// The accessibility watch reads the parameters screen, the longest, several times in its test:
// three times Playwright's thirty seconds, as in scope.spec.ts.
const ROUTE_TEST_MS = 90_000;
// The sentence of a validated type of which the last import found nothing, with its day.
const NOTHING_FOUND = /^no event of this type found by the backtest of \w{3} \d{1,2} \w{3} \d{4}$/u;

const playerPage = (id: string): Lot1Route => ({
  name: 'player',
  heading: 'Player page',
  address: `/players/${id}`,
});

const mainOf = (page: Page) => page.getByRole('main');

/** Serves, at the address of Help, a document whose `<main>` holds `main`, and opens it. */
async function open(page: Page, main: string): Promise<void> {
  await page.route('/help', async (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><html lang="en"><head><title>Help</title></head><body><main><h1>Help</h1>${main}</main></body></html>`,
    }),
  );
  await page.goto('/help');
}

/** An empty state that holds `content`, framed as `EmptyState` frames it. */
const framed = (content: string): string => `<div class="border-dashed">${content}</div>`;

test.describe('the empty states of the Lot 1 routes', () => {
  test.describe.configure({ timeout: ROUTE_TEST_MS });

  for (const route of LOT_1_ROUTES) {
    test(`[IHM-56] says why each empty list or block of "${route.heading}" at ${route.address} is empty, and what fills it`, async ({
      page,
      instance,
    }) => {
      await visitWhole(page, instance.seed, route);

      const { problems } = await emptyStates(mainOf(page));

      expect(problems).toStrictEqual([]);
    });
  }
});

test.describe('the empty states of a player page', () => {
  test('[IHM-56] shows a player without a backtest as such, with "Request a backtest", and a validated type in which the backtest found nothing with the day of that backtest', async ({
    page,
    instance,
  }) => {
    const { withoutBacktest, profiled, eventType } = await instance.seed('own-backtest-block');

    await visitWhole(page, instance.seed, playerPage(withoutBacktest.id));

    const backtest = page.getByRole('region', { name: 'Backtest', exact: true });
    await expect(backtest.getByRole('heading', { name: 'No backtest yet' })).toBeVisible();
    await expect(
      backtest.getByText(
        'No research result has been imported for him yet, so no past event counts in his profiles. Request a backtest to look for them.',
      ),
    ).toBeVisible();
    await expect(backtest.getByRole('button', { name: 'Request a backtest' })).toBeEnabled();
    // The check recognizes this `EmptyState` by its frame: otherwise it would pass on any markup.
    // The page may also hold the sentence of a type without a case, which proves nothing of it.
    const { met } = await emptyStates(mainOf(page));
    expect(met).toContain('No backtest yet');

    await visitWhole(page, instance.seed, playerPage(profiled.id));

    const line = page.getByRole('listitem', { name: eventType.name, exact: true });
    await expect(line.getByText(NOTHING_FOUND)).toBeVisible();
  });

  test('[IHM-56] says why a validated type derived from the calendar has no case yet', async ({
    page,
    instance,
    request,
  }) => {
    const answer = await request.post('/api/test/seed', {
      data: { scenarios: ['validated-type-with-calendar-sibling'] },
    });
    expect(answer.ok()).toBe(true);
    const { player } = await instance.seed('own-player-with-cases');

    await visitWhole(page, instance.seed, playerPage(player.id));

    const line = page.getByRole('listitem', { name: "Player's birthday", exact: true });
    await expect(line.getByText(NO_CASE_YET)).toBeVisible();
    await expect(line.getByText(NO_CALENDAR_CASE_REASON)).toBeVisible();
  });
});

test.describe('the checks', () => {
  const LINK = '<a href="/players">Open the players</a>';

  const EMPTY_STATES: readonly Readonly<{ of: string; main: string; found: object }>[] = [
    {
      of: 'a list without items',
      main: '<h2>Requests</h2><ul></ul>',
      found: { problems: ['A list or a table under "Requests" has no item'], met: [] },
    },
    {
      of: 'a table without rows',
      main: '<h2>Games</h2><table><thead><tr><th>Day</th></tr></thead><tbody></tbody></table>',
      found: { problems: ['A list or a table under "Games" has no item'], met: [] },
    },
    {
      of: 'a block with its heading alone, before another block',
      main: '<div><h2>Requests</h2></div><div><h2>Games</h2><p>2 games</p></div>',
      found: { problems: ['The block "Requests" holds its heading alone'], met: [] },
    },
    {
      of: 'a last block with its heading and its closed definition alone',
      main: '<h2><button type="button" popovertarget="d">Backtest</button><span id="d" popover>A search.</span></h2>',
      found: { problems: ['The block "Backtest" holds its heading alone'], met: [] },
    },
    {
      of: 'an empty state without a title',
      main: framed(`<p>You follow no player.</p>${LINK}`),
      found: { problems: ['An empty state has no title: "You follow no player."'], met: [''] },
    },
    {
      of: 'an empty state without a reason',
      main: framed(`<h2>No player</h2>${LINK}`),
      found: { problems: ['"No player" gives no reason of its own'], met: ['No player'] },
    },
    {
      of: 'an empty state whose reason repeats its title',
      main: framed(`<h2>No player</h2><p>No player</p>${LINK}`),
      found: { problems: ['"No player" gives no reason of its own'], met: ['No player'] },
    },
    {
      of: 'an empty state that nothing says how to fill',
      main: framed('<h2>No player</h2><p>The list is empty.</p>'),
      found: {
        problems: ['"No player" does not say what fills it: "The list is empty."'],
        met: ['No player'],
      },
    },
    {
      of: 'a type without a case and without its reason',
      main: `<h2>Profiles</h2><ul><li><h3>Birthday</h3><p>${NO_CASE_YET}</p></li></ul>`,
      found: { problems: [`"${NO_CASE_YET}" gives no reason of its own`], met: [NO_CASE_YET] },
    },
    {
      of: 'nothing on a screen whose empty states are whole',
      main: [
        framed(`<h2>No player</h2><p>You follow none.</p>${LINK}`),
        framed(
          '<h2>No request imported</h2><p>A request is imported once you paste its result on its screen.</p>',
        ),
        `<h2>Profiles</h2><ul><li><h3>Birthday</h3><p>${NO_CASE_YET}</p><p>${NO_CALENDAR_CASE_REASON}</p></li></ul>`,
        '<h2>Cases</h2><p>No case in this group.</p>',
      ].join(''),
      found: { problems: [], met: ['No player', 'No request imported', NO_CASE_YET] },
    },
  ];

  for (const { of, main, found } of EMPTY_STATES) {
    test(`the check of the empty states finds ${of}`, async ({ page }) => {
      await open(page, main);

      expect(await emptyStates(mainOf(page))).toStrictEqual(found);
    });
  }

  const DISABLED = '<button disabled aria-describedby="why">Save</button>';

  const FORMS: readonly Readonly<{ of: string; main: string; found: object }>[] = [
    {
      of: 'a form whose button stays active',
      main: '<form><button>Save</button></form>',
      found: { problems: ['"Save" stays active offline'], met: ['Save'] },
    },
    {
      of: 'a form whose confirmation still opens',
      main: '<form><button type="button" aria-haspopup="dialog">Delete</button></form>',
      found: { problems: ['"Delete" stays active offline'], met: ['Delete'] },
    },
    {
      of: 'a button disabled without a reason',
      main: '<form><button disabled>Save</button></form>',
      found: { problems: ['"Save" is disabled without the offline reason'], met: ['Save'] },
    },
    {
      of: 'a button disabled with another reason',
      main: `<form>${DISABLED}<p id="why">Validate a type first.</p></form>`,
      found: { problems: ['"Save" is disabled without the offline reason'], met: ['Save'] },
    },
    {
      of: 'a form without a button that sends it',
      main: '<form><button type="button">Add a line</button></form>',
      found: {
        problems: ['A form has no button that sends it or asks for its confirmation'],
        met: [],
      },
    },
    {
      of: 'nothing in a form that waits with its reason, nor in a filter',
      main: `<form>${DISABLED}<p id="why">${OFFLINE_REASON}</p></form><form role="search" aria-label="Players"><button>Show</button></form>`,
      found: { problems: [], met: ['Save'] },
    },
  ];

  for (const { of, main, found } of FORMS) {
    test(`the check of the forms offline finds ${of}`, async ({ page }) => {
      await open(page, main);

      expect(await formsOffline(mainOf(page))).toStrictEqual(found);
    });
  }
});
