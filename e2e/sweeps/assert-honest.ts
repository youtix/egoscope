/**
 * The checks of the honest display, on any screen of either lot: a mean gap has its range and
 * its number of cases, a verdict its profile confidence and its number of valid cases, a case
 * its origin, and the summary of a profile the split of its valid cases (SEN-38, VUE-05, IHM-45,
 * IHM-46). They read what the visible `<main>` shows once, without waiting: the caller first
 * waits until the screen is whole, as `visit` of crawl.ts does.
 */
import type { Page } from '@playwright/test';

/** An element that the screen shows: its tag, its accessible label when it has one, and what it holds. */
type Shown = Readonly<{
  tag: string;
  label: string | null;
  content: readonly (Shown | string)[];
}>;

/** An element of the screen, and those around it, the nearest first. */
type Place = Readonly<{ shown: Shown; around: readonly Shown[] }>;

/** What one check found: how many occurrences it met, and the problem of each that is wrong. */
type Check = Readonly<{ met: number; problems: readonly string[] }>;

/** What a screen shows of each kind, and every problem, with the text of its block. */
export type Honesty = Readonly<{
  problems: readonly string[];
  met: Readonly<
    Record<
      | 'meanGaps'
      | 'controlGaps'
      | 'verdicts'
      | 'belowThreshold'
      | 'historicalCases'
      | 'trackedCases'
      | 'splits'
      | 'summaries',
      number
    >
  >;
}>;

// The labels and the values of the figures, as every screen writes them.
const MEAN_GAP = 'Mean gap';
const RANGE = /^Range from [+−]?\d+\.\d+ to [+−]?\d+\.\d+$/u;
const VALID_CASES = /^([\d,]+) valid cases?$/u;
const VERDICT = /^(?:inconclusive|(?:possible|probable), (?:increase|decrease))$/u;
const CONFIDENCE = /^Profile confidence (?:Low|Medium|High)$/u;
const BELOW_THRESHOLD = 'inconclusive for this player';
const BELOW_THRESHOLD_COUNTS =
  /^inconclusive for this player \(([\d,]+) valid cases? of the [\d,]+ needed\)$/u;
const ORIGIN = /^(?:Historical|Tracked)$/u;
// A split names the origins that hold cases alone, or no origin when there is no valid case.
const SPLIT = /^[\d,]+ valid cases?:/u;
const SPLIT_PARTS =
  /^([\d,]+) valid cases?: (?:([1-9][\d,]*) historical(?:, ([1-9][\d,]*) tracked)?|([1-9][\d,]*) tracked)$/u;
const NO_VALID_CASE = '0 valid cases';
const LEADING_NUMBER = /^[\d,]+/u;

// The places that follow a rule of their own.
const CONTROL = 'Including excluded cases';
const CONTROL_GAP = /^[+−]?\d+\.\d\d$/u;
const CONTROL_CASES = /^[1-9][\d,]* cases? with a gap$/u;
const NO_CONTROL_CASE = '0 cases with a gap';
const CONTROL_VERDICT = /^The verdict would be .+\.$/u;
const HISTORY = 'Verdict history';
const TREND_OF_THE_TYPE = 'general trend of the type, does not describe this player';
const OPEN_THE_PROFILE = /^Open the profile of /u;
const OPEN_THE_CASE = /^Open the case$/u;

// How much of a long block a problem quotes.
const QUOTED_CHARACTERS = 300;

/** What `main` shows: a closed definition or a screen that the router keeps is not shown. Runs in the page. */
function snapshot(main: Element): Shown {
  const { document, getComputedStyle, CSS } = globalThis;
  const labelOf = (element: Element): string | null => {
    const id = element.getAttribute('aria-labelledby');
    return id === null
      ? element.getAttribute('aria-label')
      : (document.querySelector(`#${CSS.escape(id)}`)?.textContent ?? null);
  };
  const read = (element: Element): Shown => ({
    tag: element.localName,
    label: labelOf(element),
    content: [...element.childNodes].flatMap((node): readonly (Shown | string)[] | string => {
      if (node instanceof Element) {
        return getComputedStyle(node).display === 'none' ? [] : [read(node)];
      }
      return node.nodeType === node.TEXT_NODE ? (node.textContent ?? '') : [];
    }),
  });
  return read(main);
}

const childrenOf = (shown: Shown): readonly Shown[] =>
  shown.content.filter((part) => typeof part !== 'string');

/** The text of an element, its elements apart from one another by a space. */
function textOf(shown: Shown): string {
  return shown.content
    .map((part) => (typeof part === 'string' ? part : ` ${textOf(part)} `))
    .join('')
    .replaceAll(/\s+/gu, ' ')
    .trim();
}

/** Every element of `shown`, itself included, in the order of the screen. */
const placesIn = (shown: Shown, around: readonly Shown[] = []): readonly Place[] => [
  { shown, around },
  ...childrenOf(shown).flatMap((child) => placesIn(child, [shown, ...around])),
];

/** The elements of `area` that hold a text and no element. */
const leavesIn = (area: Shown): readonly Place[] =>
  placesIn(area).filter(({ shown }) => childrenOf(shown).length === 0);

/**
 * The items of a list that hold a link whose text is what `name` asks. The link may hold its
 * text in an element of its own, as a `LinkButton` does, or directly, as a `TextLink` does.
 */
const itemsWithLink = (area: Shown, name: RegExp): readonly Shown[] =>
  placesIn(area)
    .filter(({ shown }) => shown.tag === 'a' && name.test(textOf(shown)))
    .flatMap(({ around }) => around.find(({ tag }) => tag === 'li') ?? []);

const quote = (shown: Shown): string => textOf(shown).slice(0, QUOTED_CHARACTERS);

/** The block of a figure: the parent of the paragraph that `place` stands in, or its own parent. */
function blockOf({ shown, around }: Place): Shown {
  const path = [shown, ...around];
  const paragraph = path.findIndex(({ tag }) => tag === 'p');
  return path[Math.max(paragraph, 0) + 1] ?? shown;
}

/** The lines of a block, each the text of one of its own elements. */
const linesOf = (block: Shown): readonly string[] => childrenOf(block).map((line) => textOf(line));

/** The details of every fact of `area` whose term is `term`. */
const detailsOf = (area: Shown, term: string): readonly Shown[] =>
  placesIn(area)
    .filter(({ shown }) => shown.tag === 'dt' && textOf(shown) === term)
    .flatMap(({ around }) => around.slice(0, 1).flatMap((fact) => childrenOf(fact)))
    .filter(({ tag }) => tag === 'dd');

/** `message` with the text of `block`, unless one of `lines` is what `pattern` asks. */
const missing = (
  { block, lines }: Readonly<{ block: Shown; lines: readonly string[] }>,
  pattern: RegExp,
  message: string,
): readonly string[] =>
  lines.some((line) => pattern.test(line)) ? [] : [`${message}: ${quote(block)}`];

/** Every "Mean gap" has its range and its number of valid cases in its own block (SEN-38, IHM-45). */
function checkMeanGaps(main: Shown): Check {
  const gaps = leavesIn(main).filter(({ shown }) => textOf(shown) === MEAN_GAP);
  const problems = gaps.flatMap((gap) => {
    const block = blockOf(gap);
    const facts = { block, lines: linesOf(block) };
    return [
      ...missing(facts, RANGE, 'A mean gap without its range'),
      ...missing(facts, VALID_CASES, 'A mean gap without its number of valid cases'),
    ];
  });
  return { met: gaps.length, problems };
}

/**
 * The control gap of a profile, which has no label "Mean gap", has its range and the number of
 * the cases that it counts, which are not all valid; without a gap, it counts none (SEN-38).
 */
function checkControlGaps(main: Shown): Check {
  const controls = detailsOf(main, CONTROL).map((block) => {
    const lines = placesIn(block).map(({ shown }) => textOf(shown));
    return { block, lines, hasGap: lines.some((line) => CONTROL_GAP.test(line)) };
  });
  const problems = controls.flatMap(({ hasGap, ...facts }) =>
    hasGap
      ? [
          ...missing(facts, RANGE, 'A control gap without its range'),
          ...missing(facts, CONTROL_CASES, 'A control gap without its number of cases'),
        ]
      : missing(facts, new RegExp(`^${NO_CONTROL_CASE}$`, 'u'), 'A control without its cases'),
  );
  return { met: controls.filter(({ hasGap }) => hasGap).length, problems };
}

/**
 * Every verdict has its profile confidence and its number of valid cases in its own block
 * (VUE-05, IHM-45). It is found by its value, since "Verdict" also labels a filter. Two places
 * alone are exempt:
 * - the list "Verdict history", whose changes have no count of valid cases, since none is
 *   stored then (CL-IHM-33);
 * - the sentence "The verdict would be …." under "Including excluded cases", which is no verdict
 *   of the profile and has no confidence (CL-SEN-32). Anywhere else, that sentence is a problem.
 */
function checkVerdicts(main: Shown): Check {
  const controls = detailsOf(main, CONTROL);
  const shown = leavesIn(main).filter(({ around }) =>
    around.every(({ tag, label }) => tag !== 'ol' || label !== HISTORY),
  );
  const verdicts = shown.filter((place) => VERDICT.test(textOf(place.shown)));
  const ofNoControl = shown.filter(
    (place) =>
      CONTROL_VERDICT.test(textOf(place.shown)) &&
      place.around.every((area) => !controls.includes(area)),
  );
  const problems = verdicts.flatMap((verdict) => {
    const block = blockOf(verdict);
    const facts = { block, lines: linesOf(block) };
    return [
      ...missing(facts, CONFIDENCE, 'A verdict without its profile confidence'),
      ...missing(facts, VALID_CASES, 'A verdict without its number of valid cases'),
    ];
  });
  return {
    met: verdicts.length,
    problems: [
      ...problems,
      ...ofNoControl.map((place) => `The verdict of a control outside it: ${quote(place.shown)}`),
    ],
  };
}

/** The sentence of a profile below the case threshold gives its valid cases and the threshold (SEN-31, SEN-38). */
function checkBelowThreshold(main: Shown): Check {
  const sentences = leavesIn(main).filter(({ shown }) => textOf(shown).startsWith(BELOW_THRESHOLD));
  return {
    met: sentences.length,
    problems: sentences
      .filter(({ shown }) => !BELOW_THRESHOLD_COUNTS.test(textOf(shown)))
      .map(({ shown }) => `A profile below the threshold without its counts: ${quote(shown)}`),
  };
}

/**
 * The cases that the screen presents: each item of a list with the link "Open the case", and the
 * region "Case" of a case page. A link or a sentence that only cites a case, such as the to-do
 * list of Home or "The verdict no longer holds without case …", leads to the case, which shows
 * its origin (IHM-17, CL-IHM-21).
 */
function casesOf(main: Shown): readonly Shown[] {
  const pages = placesIn(main)
    .map(({ shown }) => shown)
    .filter(({ tag, label }) => tag === 'section' && label === 'Case');
  return [...itemsWithLink(main, OPEN_THE_CASE), ...pages];
}

const originsOf = (shown: Shown): readonly string[] =>
  detailsOf(shown, 'Origin').map((origin) => textOf(origin));

/** Every case that the screen presents says its origin in full, once (IHM-46). */
function checkCases(main: Shown): Check {
  const cases = casesOf(main);
  return {
    met: cases.length,
    problems: cases
      .filter((shown) => {
        const origins = originsOf(shown);
        return origins.length !== 1 || origins.some((origin) => !ORIGIN.test(origin));
      })
      .map((shown) => `A case without its origin: ${quote(shown)}`),
  };
}

const numberOf = (written = '0'): number => Number(written.replaceAll(',', ''));

/** Every split that the screen shows, wherever it stands, has parts that add up to its total (IHM-46). */
function checkSplits(main: Shown): Check {
  const splits = leavesIn(main).filter(({ shown }) => SPLIT.test(textOf(shown)));
  const problems = splits
    .filter(({ shown }) => {
      const parts = SPLIT_PARTS.exec(textOf(shown));
      const [, total, historical, tracked, trackedAlone] = parts ?? [];
      return (
        parts === null ||
        numberOf(total) !== numberOf(historical) + numberOf(tracked) + numberOf(trackedAlone)
      );
    })
    .map(({ shown }) => `A split that does not add up: ${quote(shown)}`);
  return { met: splits.length, problems };
}

/** `shown` without the boxes of the general trend of a type, which describes no player. */
const withoutTrendBoxes = (shown: Shown): Shown => ({
  ...shown,
  content: shown.content
    .filter((part) => typeof part === 'string' || !linesOf(part).includes(TREND_OF_THE_TYPE))
    .map((part) => (typeof part === 'string' ? part : withoutTrendBoxes(part))),
});

/**
 * The summaries that owe the split of their valid cases (IHM-46, CA-IHM-09, CL-IHM-24): each
 * profile of the player page, the profile of the profile detail, and the trend of its own screen,
 * which is presented as a profile, once the type has one. The box of the general trend on the
 * first two (SEN-31), the trend block of the type sheet (IHM-31) and the list of the profiles
 * (CL-IHM-25) owe none in Lot 1: SEN-21, which asks it of them, is a requirement of Lot 2.
 */
function summariesOf(main: Shown): readonly Shown[] {
  const title = placesIn(main).find(({ shown }) => shown.tag === 'h1');
  switch (title === undefined ? '' : textOf(title.shown)) {
    case 'Player page': {
      return itemsWithLink(main, OPEN_THE_PROFILE).map((line) => withoutTrendBoxes(line));
    }
    case 'Profile detail': {
      return [withoutTrendBoxes(main)];
    }
    case 'General trend': {
      return checkVerdicts(main).met === 0 ? [] : [main];
    }
    default: {
      return [];
    }
  }
}

/** Whether `place` stands in the block of a mean gap or of a verdict. */
const isOfFigure = (place: Place): boolean =>
  linesOf(blockOf(place)).some((line) => RANGE.test(line) || CONFIDENCE.test(line));

/** Whether `place` is the split of a summary: one by origin, or "0 valid cases" outside a figure. */
function isSplit(place: Place): boolean {
  const text = textOf(place.shown);
  return SPLIT.test(text) || (text === NO_VALID_CASE && !isOfFigure(place));
}

/** Every summary that owes a split has one, of the valid cases that its other figures count (IHM-46). */
function checkSummaries(main: Shown): Check {
  const summaries = summariesOf(main);
  const problems = summaries.flatMap((summary) => {
    const splits = leavesIn(summary).filter((place) => isSplit(place));
    const [split] = splits;
    if (split === undefined || splits.length > 1) {
      return `A summary with ${String(splits.length)} splits by origin: ${quote(summary)}`;
    }
    const total = numberOf(LEADING_NUMBER.exec(textOf(split.shown))?.[0]);
    return leavesIn(summary)
      .map(({ shown }) => textOf(shown))
      .filter((text) => {
        const [, count] = VALID_CASES.exec(text) ?? BELOW_THRESHOLD_COUNTS.exec(text) ?? [];
        return count !== undefined && numberOf(count) !== total;
      })
      .map((text) => `A split of ${String(total)} valid cases beside "${text}"`);
  });
  return { met: summaries.length, problems };
}

/** The visible `<main>` of `page`: the router keeps the screens that it came from, hidden. */
const shownMain = async (page: Page): Promise<Shown> =>
  page.getByRole('main').filter({ visible: true }).evaluate(snapshot);

/** Reads the screen that `page` shows, as it stands, and gives what it shows and its problems. */
export async function readHonesty(page: Page): Promise<Honesty> {
  const main = await shownMain(page);
  const meanGaps = checkMeanGaps(main);
  const controlGaps = checkControlGaps(main);
  const verdicts = checkVerdicts(main);
  const belowThreshold = checkBelowThreshold(main);
  const cases = checkCases(main);
  const splits = checkSplits(main);
  const summaries = checkSummaries(main);
  const checks = [meanGaps, controlGaps, verdicts, belowThreshold, cases, splits, summaries];
  const origins = casesOf(main).flatMap((shown) => originsOf(shown));
  return {
    problems: checks.flatMap(({ problems }) => problems),
    met: {
      meanGaps: meanGaps.met,
      controlGaps: controlGaps.met,
      verdicts: verdicts.met,
      belowThreshold: belowThreshold.met,
      historicalCases: origins.filter((origin) => origin === 'Historical').length,
      trackedCases: origins.filter((origin) => origin === 'Tracked').length,
      splits: splits.met,
      summaries: summaries.met,
    },
  };
}

/** The values of every fact `term` that the visible screen of `page` shows, as it stands. */
export async function valuesOf(page: Page, term: string): Promise<readonly string[]> {
  return detailsOf(await shownMain(page), term).map((details) => textOf(details));
}
