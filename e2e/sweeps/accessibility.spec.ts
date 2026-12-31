import { pageWith } from '../fixtures/probe-pages';
import { expect, test } from '../fixtures/sweep-test';
import { overflows, signedFigures, unreachable, unseen, unspoken } from './assert-accessibility';
import { visit, WATCHED_ASSERTION_MS } from './crawl';
import { LOT_1_ROUTES } from './routes';

import type { Seed } from './routes';
import type { APIRequestContext, Locator, Page } from '@playwright/test';

// The accessibility watch reads each screen in its six states, several seconds each on the
// parameters screen, the longest: three times Playwright's thirty seconds.
const ROUTE_TEST_MS = 90_000;
// The largest text size that WCAG 2.2 AA asks a page to take without loss: 200%.
const LARGE_TEXT = '200%';
// The width at which WCAG 2.2 AA asks a page to need no sideways scroll, in CSS pixels.
const NARROW_WIDTH = 320;
// What a person who sees no color sees.
const GRAYSCALE = 'grayscale(1)';

// The scenario that writes the player Ansel Varga: seven valid historical media storms, and
// one tracked birthday whose game could not be measured.
const EVERY_STATUS = 'player-with-cases-of-every-status';
const ANSEL = '/players/0f6c2a4e-8b1d-4c3f-9a7e-5d2b1c0e9f01';

type Size = Readonly<{ width: number; height: number }>;

/** The size of the window of the project, which every state of a screen comes back to. */
function windowOf(page: Page): Size {
  const size = page.viewportSize();
  if (size === null) {
    throw new Error('The project gives its page no window.');
  }
  return size;
}

/** The same window turned: landscape on the phone, portrait on the desktop. */
const turned = ({ width, height }: Size): Size => ({ width: height, height: width });

const otherTheme = (theme: 'light' | 'dark' | 'no-preference' | null | undefined) =>
  theme === 'dark' ? 'light' : 'dark';

/** Gives the root element of the page a style over that of the app, or takes it away with ''. */
async function styleRoot(page: Page, property: 'font-size' | 'filter', value: string) {
  await page.evaluate(
    ([name, given]) => {
      globalThis.document.documentElement.style.setProperty(name, given, 'important');
    },
    [property, value] as const,
  );
}

test.describe('the Lot 1 routes', () => {
  test.describe.configure({ timeout: ROUTE_TEST_MS });

  for (const route of LOT_1_ROUTES) {
    test(`[IHM-61] [IHM-60] [IHM-01] [IHM-62] [IHM-63] stays accessible, whole and within reach at ${route.address}, in both themes, in both orientations, with large text and in a narrow window`, async ({
      page,
      instance,
      accessibility,
      colorScheme,
    }) => {
      await visit(page, instance.seed, route);
      const own = windowOf(page);

      await accessibility.check();
      expect.soft(await unspoken(page), 'What a screen reader cannot say').toStrictEqual([]);
      expect.soft(await overflows(page), 'In the own window').toStrictEqual([]);
      expect.soft(await unreachable(page), 'In the own window').toStrictEqual([]);

      await page.setViewportSize(turned(own));
      await accessibility.check();
      expect.soft(await overflows(page), 'In the other orientation').toStrictEqual([]);
      expect.soft(await unreachable(page), 'In the other orientation').toStrictEqual([]);

      await styleRoot(page, 'font-size', LARGE_TEXT);
      await accessibility.check();
      expect.soft(await overflows(page), 'Large text, other orientation').toStrictEqual([]);

      await page.setViewportSize(own);
      await accessibility.check();
      expect.soft(await overflows(page), 'Large text, own window').toStrictEqual([]);

      await styleRoot(page, 'font-size', '');
      await page.setViewportSize({ width: NARROW_WIDTH, height: own.height });
      await accessibility.check();
      expect.soft(await overflows(page), 'In a window 320 pixels wide').toStrictEqual([]);

      await page.setViewportSize(own);
      await page.emulateMedia({ colorScheme: otherTheme(colorScheme) });
      await accessibility.check();
    });
  }
});

/** A page about a player, and the words that say what a color could: its address, once seeded. */
type WordedPage = Readonly<{
  title: string;
  open: (seed: Seed, request: APIRequestContext) => Promise<string>;
  words: (main: Locator) => readonly Locator[];
}>;

/** Writes the player Ansel Varga, whose page is at ANSEL. */
async function seedAnsel(request: APIRequestContext): Promise<void> {
  const answer = await request.post('/api/test/seed', { data: { scenarios: [EVERY_STATUS] } });
  expect(answer.ok()).toBe(true);
}

/** The first of the texts that read exactly `text`: the player's, before the type's trend. */
const wordsOf = (scope: Locator, text: RegExp | string): Locator =>
  scope.getByText(text, { exact: true }).first();

/** The word `word` beside the first label `label`: the player's, before the type's trend. */
const wordBeside = (scope: Locator, label: 'Mean gap' | 'Verdict', word: string): Locator =>
  scope
    .getByRole('paragraph', { includeHidden: true })
    .filter({ has: scope.page().getByText(label, { exact: true }) })
    .first()
    .getByText(word, { exact: true });

/** The first of the facts of a case that read exactly `origin`, never the choice of a filter. */
const originOf = (scope: Locator, origin: RegExp): Locator =>
  scope.getByRole('definition').filter({ hasText: origin, visible: true }).first();

const WORDED_PAGES: readonly WordedPage[] = [
  {
    title: 'the page of a player with a profile above the case threshold and one below it',
    open: async (_seed, request) => {
      await seedAnsel(request);
      return ANSEL;
    },
    words: (main) => {
      const storm = main.getByRole('listitem', { name: 'Media storm', exact: true });
      const birthday = main.getByRole('listitem', { name: "Player's birthday", exact: true });
      return [
        wordBeside(storm, 'Verdict', 'inconclusive'),
        wordBeside(storm, 'Mean gap', '+0.25'),
        wordBeside(storm, 'Mean gap', 'increase'),
        wordsOf(storm, '7 valid cases: 7 historical'),
        wordsOf(birthday, 'inconclusive for this player (0 valid cases of the 5 needed)'),
      ];
    },
  },
  {
    title: 'an inconclusive profile of historical cases',
    open: async (_seed, request) => {
      await seedAnsel(request);
      return `${ANSEL}/profiles/media-storm`;
    },
    words: (main) => [
      wordBeside(main, 'Verdict', 'inconclusive'),
      wordBeside(main, 'Mean gap', '+0.25'),
      wordBeside(main, 'Mean gap', 'increase'),
      wordsOf(main, '7 valid cases: 7 historical'),
      originOf(main, /^Historical$/u),
    ],
  },
  {
    title: 'a profile whose one case is tracked, not measurable',
    open: async (_seed, request) => {
      await seedAnsel(request);
      return `${ANSEL}/profiles/birthday`;
    },
    words: (main) => [
      wordsOf(main, 'inconclusive for this player (0 valid cases of the 5 needed)'),
      originOf(main.getByRole('region', { name: /^Cases not measurable/u }), /^Tracked$/u),
    ],
  },
  {
    title: 'a profile whose verdict has a direction',
    open: async (seed) => {
      const { player, eventType } = await seed('own-player-with-cases');
      return `/players/${player.id}/profiles/${eventType.id}`;
    },
    words: (main) => [
      wordBeside(main, 'Verdict', 'possible, increase'),
      wordBeside(main, 'Mean gap', '+0.95'),
      wordBeside(main, 'Mean gap', 'increase'),
      wordsOf(main, '5 valid cases: 5 historical'),
      originOf(main, /^Historical$/u),
    ],
  },
];

test.describe('without color', () => {
  for (const { title, open, words } of WORDED_PAGES) {
    test(`[CA-IHM-16] [IHM-61] gives the verdict, the direction and the origin in words, in forced colors and in grayscale, on ${title}`, async ({
      page,
      instance,
      request,
      colorScheme,
    }) => {
      await page.goto(await open(instance.seed, request));
      const texts = words(page.getByRole('main'));

      // On the light theme on both devices. For the color of a text, axe reads
      // `-webkit-text-fill-color`, which Chromium leaves as the app gives it while it paints the
      // text in the forced color: on the dark theme axe then compares two colors that are never
      // painted together, and reports a contrast that no one sees. The forced palette is the
      // system's own, and what is proven here is that the words stay.
      await page.emulateMedia({ colorScheme: 'light', forcedColors: 'active' });
      for (const text of texts) {
        await expect(text).toBeVisible({ timeout: WATCHED_ASSERTION_MS });
        expect(await unseen(text), 'Words that no one sees').toStrictEqual([]);
      }

      await page.emulateMedia({ colorScheme, forcedColors: 'none' });
      await styleRoot(page, 'filter', GRAYSCALE);
      for (const text of texts) {
        await expect(text).toBeVisible({ timeout: WATCHED_ASSERTION_MS });
        expect(await unseen(text), 'Words that no one sees').toStrictEqual([]);
      }
    });
  }

  test('[SEN-24] [CL-SEN-15] gives neither a mean gap nor a direction to a player without a valid case', async ({
    page,
    request,
  }) => {
    await seedAnsel(request);
    await page.goto(`${ANSEL}/profiles/birthday`);
    const main = page.getByRole('main');
    await expect(wordsOf(main, /^inconclusive for this player/u)).toBeVisible();
    // The trend of the type, which describes other players, may have both.
    const trend = main.getByRole('region', { name: /^general trend of the type/u });

    for (const text of [/^Mean gap$/u, /\b(?:increase|decrease)\b/u]) {
      await expect(main.getByText(text)).toHaveCount(await trend.getByText(text).count());
    }
  });

  test('[IHM-62] meets signed figures, named buttons and named links on a profile, and finds every one of them said', async ({
    page,
    instance,
  }) => {
    const { player, eventType } = await instance.seed('own-player-with-cases');
    await page.goto(`/players/${player.id}/profiles/${eventType.id}`);
    const main = page.getByRole('main');
    await expect(main.getByRole('button', { name: 'Verdict', exact: true })).toBeVisible();
    await expect(main.getByRole('link', { name: player.name, exact: true })).toBeVisible();

    const figures = await signedFigures(page);

    expect(figures.map(({ text }) => text)).toContain('+0.95');
    expect(await unspoken(page)).toStrictEqual([]);
  });
});

test.describe('a long text', () => {
  test('[IHM-63] wraps the whole unfolded prompt inside its region, in both orientations and in a narrow window', async ({
    page,
    instance,
  }) => {
    const { request } = await instance.seed('own-request-to-do');
    await page.goto(`/backtests/${String(request.id)}`);
    await page.getByRole('button', { name: 'Show all' }).click();
    await expect(page.getByRole('button', { name: 'Show less' })).toBeVisible();
    const prompt = page.getByRole('region', { name: 'Prompt', exact: true });
    const own = windowOf(page);

    for (const size of [own, turned(own), { width: NARROW_WIDTH, height: own.height }]) {
      await page.setViewportSize(size);

      await expect(prompt).toHaveText(request.promptText);
      const { content, box } = await prompt.evaluate((region) => ({
        content: region.scrollWidth,
        box: region.clientWidth,
      }));
      expect(content).toBeLessThanOrEqual(box);
      expect(await overflows(page)).toStrictEqual([]);
    }
  });
});

/** What a problem shows of the element that `html` writes. */
const shown = (html: string): string => html.slice(0, 120);

/** A document with `body` in `main`, and a navigation bar fixed at the bottom of the window. */
const pageWithBar = (body: string): string =>
  `${pageWith(body)}<nav aria-label="Main" style="position: fixed; inset: auto 0 0; height: 4rem"></nav>`;

test.describe('the checks, on a small document of their own', () => {
  const CUT =
    '<p style="width: 8rem; overflow: hidden; white-space: nowrap; text-overflow: ellipsis">A text cut by an ellipsis</p>';
  const CLAMPED =
    '<p style="width: 8rem; overflow: hidden; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 1">Lines that a clamp cuts</p>';
  const WIDE = '<div style="width: 4000px">A block wider than the page</div>';
  const ADDRESS =
    '<input type="text" aria-label="Address" style="width: 8rem" value="https://example.test/a-long-address-of-an-article">';
  const CUT_NUMBER =
    '<input type="text" inputmode="decimal" aria-label="Threshold" style="width: 3rem" value="1234567.89">';
  const NAMELESS_BUTTON = '<button type="button"><svg aria-hidden="true"></svg></button>';
  const NAMELESS_LINK = '<a href="/help"><svg aria-hidden="true"></svg></a>';
  const HIDDEN_SIGN = '<span aria-hidden="true">+</span>';
  const HYPHEN = '<span>-0.30</span>';
  // Tall enough that the page ends below the window.
  const TALL = '<div style="height: 3000px">Many lines</div>';
  const ACTION = '<button type="button">Save the player</button>';

  test('[IHM-60] [IHM-01] finds the page that scrolls sideways, the text cut by an ellipsis, the block wider than the page and the cut number, and leaves a long address in its field', async ({
    page,
  }) => {
    await page.setContent(pageWith(`${CUT}${CLAMPED}${WIDE}${ADDRESS}${CUT_NUMBER}`));

    expect(await overflows(page)).toStrictEqual([
      'the page scrolls sideways',
      `wider than its box: ${shown(WIDE)}`,
      `cut by an ellipsis: ${shown(CUT)}`,
      `cut by an ellipsis: ${shown(CLAMPED)}`,
      `wider than its box: ${shown(CUT_NUMBER)}`,
    ]);
  });

  test('[IHM-62] finds the button and the link without a name, the sign hidden from screen readers and the ASCII hyphen', async ({
    page,
  }) => {
    await page.setContent(
      pageWith(`${NAMELESS_BUTTON}${NAMELESS_LINK}<p>${HIDDEN_SIGN}0.25</p><p>${HYPHEN}</p>`),
    );

    expect(await unspoken(page)).toStrictEqual([
      `button without a name: ${NAMELESS_BUTTON}`,
      `link without a name: ${NAMELESS_LINK}`,
      `sign hidden from screen readers: ${HIDDEN_SIGN}`,
      `gap written with the ASCII hyphen: ${HYPHEN}`,
    ]);
  });

  test('[IHM-01] [IHM-63] finds the last action under the navigation bar, a page without the bar, and a bar that is not displayed', async ({
    page,
  }) => {
    await page.setContent(pageWithBar(`${TALL}${ACTION}`));
    expect(await unreachable(page)).toStrictEqual([`under the navigation bar: ${ACTION}`]);

    await page.setContent(pageWith(ACTION));
    expect(await unreachable(page)).toStrictEqual(['no navigation bar']);

    await page.setContent(`${pageWithBar(ACTION)}<style>nav { display: none }</style>`);
    expect(await unreachable(page)).toStrictEqual(['no navigation bar']);
  });

  test('[CA-IHM-16] [IHM-61] finds a direction and a verdict that no one sees, however they are hidden, beside a label and a figure that are shown', async ({
    page,
  }) => {
    const onePixel =
      'position: absolute; width: 1px; height: 1px; overflow: hidden; white-space: nowrap';
    const hidings = [
      'display: none',
      'visibility: hidden',
      'opacity: 0',
      'font-size: 0',
      onePixel,
      `${onePixel}; clip-path: inset(50%)`,
      'clip-path: inset(50%)',
      'position: absolute; left: -9999px',
    ];
    const main = page.getByRole('main');

    for (const hiding of hidings) {
      const gap = `<p><span>Mean gap</span> <span>+0.25</span> <span style="${hiding}">increase</span></p>`;
      const verdict = `<p><button type="button">Verdict</button> <span style="${hiding}">inconclusive</span></p>`;
      await page.setContent(pageWith(`${gap}${verdict}<p>inconclusive, increase</p>`));

      expect(await unseen(main), hiding).toStrictEqual(['increase', 'inconclusive']);
      const direction = wordBeside(main, 'Mean gap', 'increase');
      expect(await unseen(direction), hiding).toStrictEqual(['increase']);
      const level = wordBeside(main, 'Verdict', 'inconclusive');
      expect(await unseen(level), hiding).toStrictEqual(['inconclusive']);
      expect(await unseen(wordBeside(main, 'Mean gap', '+0.25')), hiding).toStrictEqual([]);
    }
  });

  test('finds nothing on a document that breaks none of the rules', async ({ page }) => {
    const figures = '<p>Mean gap <span>+0.25</span> <span>\u{2212}0.30</span></p>';
    const body = `<p>A text that wraps, of 2026-12-30</p>${figures}<a href="/help">Help</a>${ADDRESS}${TALL}${ACTION}<div style="height: 5rem"></div>`;
    await page.setContent(pageWithBar(body));

    expect(await overflows(page)).toStrictEqual([]);
    expect(await unspoken(page)).toStrictEqual([]);
    expect(await unreachable(page)).toStrictEqual([]);
    expect(await unseen(page.getByRole('main'))).toStrictEqual([]);
    expect(await signedFigures(page)).toStrictEqual([
      { text: '+0.25', fault: null, markup: '<span>+0.25</span>' },
      { text: '\u{2212}0.30', fault: null, markup: '<span>\u{2212}0.30</span>' },
    ]);
  });
});
