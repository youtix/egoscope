import { expect, test } from '../fixtures/sweep-test';
import { readHonesty, valuesOf } from './assert-honest';
import { visit } from './crawl';
import { LOT_1_ROUTES } from './routes';

import type { Lot1Route } from './routes';
import type { APIRequestContext, Locator, Page } from '@playwright/test';

// The accessibility watch reads a long screen several times in its test, such as the parameters or
// the to-do list of Home: three times Playwright's thirty seconds, as scope.spec.ts gives each route.
const ROUTE_TEST_MS = 90_000;

// The scenario that writes Ansel Varga: a media storm profile with cases of every status, and a
// birthday profile whose one case, tracked, is not measurable.
const EVERY_STATUS = 'player-with-cases-of-every-status';
const ANSEL = '/players/0f6c2a4e-8b1d-4c3f-9a7e-5d2b1c0e9f01';
const ANSEL_BIRTHDAY = `${ANSEL}/profiles/birthday`;
const ANSEL_ROUTES: readonly Lot1Route[] = [
  { name: 'player', heading: 'Player page', address: ANSEL },
  { name: 'profile', heading: 'Profile detail', address: `${ANSEL}/profiles/media-storm` },
  { name: 'profile', heading: 'Profile detail', address: ANSEL_BIRTHDAY },
  { name: 'generalTrend', heading: 'General trend', address: '/types/media-storm/trend' },
];

const profileRoute = (playerId: string, typeId: string): Lot1Route => ({
  name: 'profile',
  heading: 'Profile detail',
  address: `/players/${playerId}/profiles/${typeId}`,
});

const TREND_BOX = 'general trend of the type, does not describe this player';
// A gap, and an index, a mean or a standard deviation, as the screens write them.
const GAP = /^[+−]?\d+\.\d\d$/u;
const ON_THE_INDEX_SCALE = /^−?\d+\.\d{3}$/u;
const CASE_ADDRESS = /\/cases\/\d+$/u;
const EVENT_ADDRESS = /\/events\/\d+$/u;

/** The visible `<main>`: the router keeps the screens that it came from, hidden, beside it. */
const shownMain = (page: Page): Locator => page.getByRole('main').filter({ visible: true });

/** The cases that the lists of the screen show, each with the link that opens it. */
const casesOf = (page: Page): Locator =>
  shownMain(page)
    .getByRole('listitem')
    .filter({ has: page.getByRole('link', { name: 'Open the case' }) });

async function seedEveryStatus(request: APIRequestContext): Promise<void> {
  const answer = await request.post('/api/test/seed', { data: { scenarios: [EVERY_STATUS] } });
  expect(answer.ok()).toBe(true);
}

/** Waits until the first-level heading of the visible screen is `heading`. */
async function expectScreen(page: Page, heading: string): Promise<void> {
  await expect(shownMain(page).getByRole('heading', { level: 1 })).toHaveAccessibleName(heading);
}

/** Waits until the visible screen shows the fact `term` once, with a value that `pattern` matches. */
async function expectFact(page: Page, term: string, pattern: RegExp): Promise<void> {
  await expect
    .poll(async () => valuesOf(page, term), `The fact "${term}"`)
    .toStrictEqual([expect.stringMatching(pattern)]);
}

/**
 * From a screen that lists cases, follows the gap of the first one to the case, with the index
 * of its game and the mean and the standard deviation of its season, then to its event, with the
 * link of its source, one that the instance `key` wrote.
 */
async function followGapToSource(page: Page, key: string): Promise<void> {
  await casesOf(page).first().getByRole('link', { name: GAP }).click();
  await expect(page).toHaveURL(CASE_ADDRESS);
  await expectScreen(page, 'Case detail');
  await expectFact(page, 'Index', ON_THE_INDEX_SCALE);
  await expectFact(page, 'Mean', ON_THE_INDEX_SCALE);
  await expectFact(page, 'SD', ON_THE_INDEX_SCALE);

  await shownMain(page).getByRole('link', { name: 'Open the event' }).click();
  await expect(page).toHaveURL(EVENT_ADDRESS);
  await expectScreen(page, 'Event page');
  const source = `https://news.example.com/own-player-with-cases/${key}/`;
  await expect(shownMain(page).getByRole('link', { name: source })).toHaveAttribute(
    'href',
    new RegExp(String.raw`^${source}\d{4}-\d{2}-\d{2}$`, 'u'),
  );
}

// Small documents, as the screens build their blocks.
const gap = (...lines: readonly string[]): string =>
  `<div><p><span>Mean gap</span> <span>+0.80</span> <span>increase</span></p>${lines.join('')}</div>`;
const verdict = (...lines: readonly string[]): string =>
  `<div><p><span>Verdict</span> <span>possible, increase</span></p>${lines.join('')}</div>`;
const facts = (term: string, details: string): string =>
  `<dl><div><dt>${term}</dt><dd>${details}</dd></div></dl>`;
const RANGE = '<p><span>Range</span> <span>from +0.09 to +1.51</span></p>';
const COUNT = '<p>7 valid cases</p>';
const CONFIDENCE = '<p><span>Profile confidence</span> <span>Medium</span></p>';
const OPEN_THE_CASE = '<a href="/cases/7">Open the case</a>';
// A LinkButton holds its label in an element of its own, a TextLink holds it directly.
const OPEN_THE_CASE_BUTTON = '<a href="/cases/8"><span>Open the case</span></a>';
const OPEN_THE_PROFILE =
  '<a href="/players/1/profiles/2"><span>Open the profile of Media storm</span></a>';
const SPLIT = '<p>7 valid cases: 7 historical</p>';
const PLAYER_PAGE = '<h1>Player page</h1>';

// Each wrong document, and exactly what the checks say of it.
const WRONG_DOCUMENTS = [
  {
    title: '[IHM-45] names a mean gap without its range',
    main: gap(COUNT),
    problem: 'A mean gap without its range: Mean gap +0.80 increase 7 valid cases',
  },
  {
    title: '[IHM-45] names a mean gap without its number of cases, whatever the next block counts',
    main: `${gap(RANGE)}<div>${COUNT}</div>`,
    problem:
      'A mean gap without its number of valid cases: Mean gap +0.80 increase Range from +0.09 to +1.51',
  },
  {
    title: '[IHM-45] names a control gap without its range',
    main: facts(
      'Including excluded cases',
      '<span>+0.55</span> <span>8 cases with a gap</span> <span>The verdict would be inconclusive.</span>',
    ),
    problem:
      'A control gap without its range: +0.55 8 cases with a gap The verdict would be inconclusive.',
  },
  {
    title: '[IHM-45] names a control gap without its number of cases',
    main: facts('Including excluded cases', `<span>+0.55</span> ${RANGE}`),
    problem: 'A control gap without its number of cases: +0.55 Range from +0.09 to +1.51',
  },
  {
    title: '[IHM-45] names a control that has no gap and does not say that no case has one',
    main: facts('Including excluded cases', '<span>The verdict would be inconclusive.</span>'),
    problem: 'A control without its cases: The verdict would be inconclusive.',
  },
  {
    title: '[VUE-05] names a verdict without its profile confidence',
    main: verdict(COUNT),
    problem: 'A verdict without its profile confidence: Verdict possible, increase 7 valid cases',
  },
  {
    title: '[VUE-05] names a verdict without its number of valid cases',
    main: verdict(CONFIDENCE),
    problem:
      'A verdict without its number of valid cases: Verdict possible, increase Profile confidence Medium',
  },
  {
    title: '[VUE-05] names the verdict of a control that stands outside its place',
    main: '<p>The verdict would be probable, increase.</p>',
    problem: 'The verdict of a control outside it: The verdict would be probable, increase.',
  },
  {
    title: '[VUE-05] names a profile below the threshold without its counts',
    main: '<p>inconclusive for this player</p>',
    problem: 'A profile below the threshold without its counts: inconclusive for this player',
  },
  {
    title: '[IHM-46] names a case of a list without its origin',
    main: `<ol><li>${facts('Minutes', '31')}${OPEN_THE_CASE}</li></ol>`,
    problem: 'A case without its origin: Minutes 31 Open the case',
  },
  {
    title: '[IHM-46] names a case page without its origin',
    main: `<section aria-label="Case">${facts('Status', 'Valid')}</section>`,
    problem: 'A case without its origin: Status Valid',
  },
  {
    title: '[IHM-46] names a split whose parts do not add up to its total',
    main: '<p>7 valid cases: 4 historical, 2 tracked</p>',
    problem: 'A split that does not add up: 7 valid cases: 4 historical, 2 tracked',
  },
  {
    title: '[IHM-46] [CL-IHM-24] names a profile without the split of its valid cases',
    main: `${PLAYER_PAGE}<ul><li>${verdict(CONFIDENCE, COUNT)}${OPEN_THE_PROFILE}</li></ul>`,
    problem:
      'A summary with 0 splits by origin: Verdict possible, increase Profile confidence Medium 7 valid cases Open the profile of Media storm',
  },
  {
    title: '[IHM-46] [CL-IHM-24] names a profile with two splits',
    main: `${PLAYER_PAGE}<ul><li>${SPLIT}${SPLIT}${OPEN_THE_PROFILE}</li></ul>`,
    problem:
      'A summary with 2 splits by origin: 7 valid cases: 7 historical 7 valid cases: 7 historical Open the profile of Media storm',
  },
  {
    title: '[IHM-46] [CL-IHM-24] names a profile whose split counts other cases than its verdict',
    main: `${PLAYER_PAGE}<ul><li>${verdict(CONFIDENCE, COUNT)}<p>6 valid cases: 6 historical</p>${OPEN_THE_PROFILE}</li></ul>`,
    problem: 'A split of 6 valid cases beside "7 valid cases"',
  },
];

// Every figure as it must be, with the two places where a verdict stands alone, and a sentence
// that only cites a case.
const RIGHT_DOCUMENT = [
  '<h1>Profile detail</h1>',
  verdict(CONFIDENCE, COUNT),
  '<ul><li><a href="/cases/7">The verdict no longer holds without case 7.</a></li></ul>',
  gap(RANGE, COUNT),
  '<p>7 valid cases: 5 historical, 2 tracked</p>',
  `<section><h2>${TREND_BOX}</h2>${verdict(CONFIDENCE, '<p>9 valid cases</p>')}</section>`,
  facts(
    'Including excluded cases',
    '<span>+0.55</span> <span><span>Range</span> <span>from −0.10 to +1.20</span></span> <span>8 cases with a gap</span> <span>The verdict would be inconclusive.</span>',
  ),
  `<ol><li>${facts('Origin', 'Historical')}${OPEN_THE_CASE}</li><li>${facts('Origin', 'Tracked')}${OPEN_THE_CASE_BUTTON}</li></ol>`,
  `<h2 id="history">Verdict history</h2><ol aria-labelledby="history"><li>${facts('Verdict', '<span>Before</span> <span>possible, increase</span>')}</li></ol>`,
].join('');

/** Opens a whole document whose `<main>` holds `main`, served at the address of Help. */
async function openDocument(page: Page, main: string): Promise<void> {
  await page.route('/help', async (route) =>
    route.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: `<!doctype html><html lang="en"><head><title>Help</title></head><body><main>${main}</main></body></html>`,
    }),
  );
  await page.goto('/help');
}

test.describe('the checks of the honest display', () => {
  for (const { title, main, problem } of WRONG_DOCUMENTS) {
    test(title, async ({ page }) => {
      await openDocument(page, main);

      const { problems } = await readHonesty(page);
      expect(problems).toStrictEqual([problem]);
    });
  }

  test('[IHM-45] [VUE-05] [IHM-46] finds every figure of a right document, and no problem', async ({
    page,
  }) => {
    await openDocument(page, RIGHT_DOCUMENT);

    expect(await readHonesty(page)).toStrictEqual({
      problems: [],
      met: {
        meanGaps: 1,
        controlGaps: 1,
        verdicts: 2,
        belowThreshold: 0,
        historicalCases: 1,
        trackedCases: 1,
        splits: 1,
        summaries: 1,
      },
    });
  });
});

test.describe('the figures of the Lot 1 routes', () => {
  test.describe.configure({ timeout: ROUTE_TEST_MS });

  for (const route of LOT_1_ROUTES) {
    test(`[IHM-45] [VUE-05] [IHM-46] [CL-IHM-24] shows no mean gap, verdict, case or summary without what goes with it on "${route.heading}" at ${route.address}`, async ({
      page,
      instance,
    }) => {
      await visit(page, instance.seed, route);

      const { problems } = await readHonesty(page);
      expect(problems).toStrictEqual([]);
    });
  }

  for (const route of ANSEL_ROUTES) {
    test(`[IHM-45] [VUE-05] [IHM-46] [CL-IHM-24] shows them whole for a player with cases of every status at ${route.address}`, async ({
      page,
      instance,
      request,
    }) => {
      await seedEveryStatus(request);
      await visit(page, instance.seed, route);

      const { problems } = await readHonesty(page);
      expect(problems).toStrictEqual([]);
    });
  }
});

// Without these, a sweep that finds nothing to judge would pass.
test.describe('what the checks meet', () => {
  test('[IHM-45] [VUE-05] [IHM-46] [CL-IHM-24] meets the mean gap, the verdict and the summary with its split of a player page', async ({
    page,
    instance,
  }) => {
    const { player } = await instance.seed('own-player-with-cases');
    await visit(page, instance.seed, {
      name: 'player',
      heading: 'Player page',
      address: `/players/${player.id}`,
    });

    expect(await readHonesty(page)).toMatchObject({
      problems: [],
      met: { meanGaps: 1, verdicts: 1, splits: 1, summaries: 1 },
    });
  });

  test('[IHM-45] [VUE-05] [IHM-46] [CL-IHM-24] meets a mean gap, a verdict, a historical case and a summary with its split on a profile and on a general trend', async ({
    page,
    instance,
  }) => {
    const { player, eventType } = await instance.seed('own-player-with-cases');
    const trend: Lot1Route = {
      name: 'generalTrend',
      heading: 'General trend',
      address: `/types/${eventType.id}/trend`,
    };
    // The five valid cases of the instance, alone in their type.
    const figures = {
      meanGaps: 1,
      verdicts: 1,
      historicalCases: 5,
      trackedCases: 0,
      splits: 1,
      summaries: 1,
    };

    await visit(page, instance.seed, trend);
    expect(await readHonesty(page)).toMatchObject({ problems: [], met: figures });

    await visit(page, instance.seed, profileRoute(player.id, eventType.id));
    // The box of the general trend repeats a mean gap and a verdict, without a split.
    expect(await readHonesty(page)).toMatchObject({
      problems: [],
      met: { ...figures, meanGaps: 2, verdicts: 2, controlGaps: 1 },
    });
  });

  test('[IHM-46] meets a tracked case on the birthday profile of a player and on its own page', async ({
    page,
    instance,
  }) => {
    const { player, trackedCase } = await instance.seed('own-player-to-delete');
    const tracked = { problems: [], met: { historicalCases: 0, trackedCases: 1 } };

    await visit(page, instance.seed, profileRoute(player.id, 'birthday'));
    expect(await readHonesty(page)).toMatchObject(tracked);

    await visit(page, instance.seed, {
      name: 'case',
      heading: 'Case detail',
      address: `/cases/${String(trackedCase.id)}`,
    });
    expect(await readHonesty(page)).toMatchObject(tracked);
  });

  test('[SEN-31] [CL-SEN-15] meets a profile below the threshold, with 0 valid cases and no mean gap of its own', async ({
    page,
    instance,
    request,
  }) => {
    await seedEveryStatus(request);
    await visit(page, instance.seed, {
      name: 'profile',
      heading: 'Profile detail',
      address: ANSEL_BIRTHDAY,
    });

    const main = shownMain(page);
    await expect(
      main.getByText(/^inconclusive for this player \(0 valid cases of the \d+ needed\)$/u),
    ).toBeVisible();
    await expect(main.getByText('0 valid cases', { exact: true }).first()).toBeVisible();
    // The box of the type's general trend may hold one, of other players.
    const gaps = main.getByText('Mean gap', { exact: true });
    const ofTheTrend = main.getByRole('region', { name: TREND_BOX });
    await expect(gaps).toHaveCount(await ofTheTrend.getByText('Mean gap', { exact: true }).count());
  });
});

test.describe('the way from a gap to its sources', () => {
  test('[IHM-52] leads by links from the mean gap of the player page to the profile, a case, its event and its source', async ({
    page,
    instance,
  }) => {
    const { player, eventType } = await instance.seed('own-player-with-cases');
    await page.goto(`/players/${player.id}`);
    const line = shownMain(page)
      .getByRole('listitem')
      .filter({ has: page.getByRole('heading', { name: eventType.name, exact: true }) });
    await expect(line.getByText('Mean gap', { exact: true })).toBeVisible();

    await line.getByRole('link', { name: `Open the profile of ${eventType.name}` }).click();

    await expect(page).toHaveURL(profileRoute(player.id, eventType.id).address);
    await expectScreen(page, 'Profile detail');
    await followGapToSource(page, instance.key);
  });

  test('[IHM-52] leads by links from the mean gap of the general trend to a case, its event and its source', async ({
    page,
    instance,
  }) => {
    const { eventType } = await instance.seed('own-player-with-cases');
    await page.goto(`/types/${eventType.id}/trend`);
    await expect(shownMain(page).getByText('Mean gap', { exact: true })).toBeVisible();

    await followGapToSource(page, instance.key);
  });

  test('[IHM-52] leads by links from a verdict of the profile list to the profile, a case, its event and its source', async ({
    page,
    instance,
  }) => {
    const { player, eventType } = await instance.seed('own-player-with-cases');
    await page.goto('/profiles');
    await page.getByRole('combobox', { name: 'Player' }).selectOption({ label: player.name });
    await page.getByRole('button', { name: 'Show the profiles' }).click();
    await expect(page).toHaveURL(new RegExp(`[?&]player=${player.id}(?:&|$)`, 'u'));
    const line = shownMain(page)
      .getByRole('article')
      .filter({ has: page.getByRole('heading', { name: player.name, exact: true }) })
      .filter({ hasText: eventType.name });
    await expect(line.getByText('possible, increase', { exact: true })).toBeVisible();
    // The one profile of this player, whatever the other tests seeded.
    await expect
      .poll(async () => readHonesty(page), 'The list of the profiles of the player')
      .toMatchObject({ problems: [], met: { verdicts: 1 } });

    await line.getByRole('link', { name: `Open the profile of ${eventType.name}` }).click();

    await expect(page).toHaveURL(profileRoute(player.id, eventType.id).address);
    await expectScreen(page, 'Profile detail');
    await followGapToSource(page, instance.key);
  });

  test('[IHM-52] [CL-VUE-15] [CL-IHM-21] leads from a tracked case to its calendar event, whose game stands in the place of a source', async ({
    page,
    instance,
  }) => {
    const { player } = await instance.seed('own-player-to-delete');
    await page.goto(profileRoute(player.id, 'birthday').address);
    await expect(casesOf(page)).toHaveCount(1);
    await casesOf(page).getByRole('link', { name: 'Open the case' }).click();
    await expect(page).toHaveURL(CASE_ADDRESS);
    await expectScreen(page, 'Case detail');

    // The player missed the game: the case has no index and no season to compare with.
    for (const term of ['Index', 'Mean', 'SD']) {
      expect(await valuesOf(page, term)).toStrictEqual([]);
    }
    // In the place of a source: the tip-off, the away team at the home team, and the basis.
    await expectFact(
      page,
      'Sources',
      /^Derived from the calendar .*\b2026\b.* \d{1,2}:\d{2}.* Redstone Comets at Harbor City Herons His recorded birthday: 26 October$/u,
    );
    const [game = ''] = await valuesOf(page, 'Sources');

    await shownMain(page).getByRole('link', { name: 'Open the event' }).click();

    await expect(page).toHaveURL(EVENT_ADDRESS);
    await expectScreen(page, 'Event page');
    await expectFact(page, 'Basis of the derivation', /^His recorded birthday: 26 October$/u);
    await expectFact(page, 'Home or away', /^(?:Home|Away)$/u);
    const [tipOff = 'no tip-off'] = await valuesOf(page, 'Derived game');
    const [opponent = 'no opponent'] = await valuesOf(page, 'Opponent');
    expect(game).toContain(tipOff);
    expect(game).toContain(opponent);
    expect(await valuesOf(page, 'Sources')).toStrictEqual([]);
  });
});

test.describe('the filter of the cases by origin', () => {
  test('[IHM-46] keeps the five historical cases of a player, and says that none is tracked', async ({
    page,
    instance,
  }) => {
    const { player, eventType } = await instance.seed('own-player-with-cases');
    await page.goto(profileRoute(player.id, eventType.id).address);
    const filter = shownMain(page).getByRole('search', { name: 'Cases by origin' });
    const origin = filter.getByRole('combobox', { name: 'Origin' });

    await origin.selectOption({ label: 'Historical' });
    await filter.getByRole('button', { name: 'Show the cases' }).click();

    await expect(page).toHaveURL(/[?&]origin=historical(?:&|$)/u);
    await expect(shownMain(page).getByText('5 "Historical" cases of 5')).toBeVisible();
    await expect(casesOf(page)).toHaveCount(5);

    await origin.selectOption({ label: 'Tracked' });
    await filter.getByRole('button', { name: 'Show the cases' }).click();

    await expect(page).toHaveURL(/[?&]origin=tracked(?:&|$)/u);
    await expect(
      shownMain(page).getByRole('heading', { name: 'No case of this origin' }),
    ).toBeVisible();
    await expect(casesOf(page)).toHaveCount(0);
  });
});
