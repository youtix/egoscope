/**
 * What a screen shows, and the checks of its words and formats: betting words and verdicts
 * (IHM-50, VUE-02), English (IHM-12), states (VUE-08), numbers, dates and hours (IHM-13, IHM-14),
 * the withdrawal of an event (CL-VUE-04). `readScreen` alone reads the page; every check is a
 * pure function over what it read, and gives the problems that it found, the text quoted.
 */
import { formatZoneStatement } from '@/lib/time';
import { assertNoBettingWords, definition, label, sentence, valueLabel } from '@/lib/wording';

import type { Page } from '@playwright/test';

/** A value beside its term, or an option of a field beside its label, under the nearest heading. */
export type Fact = Readonly<{ heading: string; term: string; value: string; isOption: boolean }>;

/**
 * What `<main>` shows: its lines, without the texts that are not the app's own words, the values
 * beside a term, and the names of its buttons and links.
 */
export type ShownScreen = Readonly<{
  path: string;
  language: string;
  lines: readonly string[];
  facts: readonly Fact[];
  controls: readonly string[];
}>;

type Rule = (text: string) => boolean;
type Check = (screen: ShownScreen) => readonly string[];

// The texts that are not the app's own words, each by its place (IHM-12).
const PLACES = {
  // A machine text, shown as the prompt is written.
  prompt: sentence('taxonomy.explorePromptLabel'),
  values: [
    // The address, the outlet and the title of a source, which stay as published.
    sentence('interface.sourceLink'),
    sentence('interface.sourceOutlet'),
    sentence('interface.sourceTitle'),
    // The slug of a type.
    sentence('taxonomy.typeIdentifier'),
  ],
  // The words that open the date of a source on a case page, after its link and its outlet.
  published: sentence('sensitivity.publishedOn', { date: '' }),
};

/** The lines that `main` shows outside the places left out. Runs in the page. */
const readLines = (main: HTMLElement, places: typeof PLACES): readonly string[] => {
  const isLeftOut = (element: Element): boolean => {
    const { nextElementSibling: next, previousElementSibling: term } = element;
    if (element.matches('dd')) {
      return places.values.includes(term?.textContent ?? '');
    }
    const after = [next, next?.nextElementSibling].map((sibling) => sibling?.textContent ?? '');
    return (
      after.some((text) => text.startsWith(places.published)) ||
      // What the owner types in a field is not the app's either.
      element.matches('textarea') ||
      element.ariaLabel === places.prompt
    );
  };
  const leftOut = [
    ...main.querySelectorAll(
      ':scope dd, :scope dd li > *, :scope textarea, :scope [role="region"]',
    ),
  ].filter((element) => isLeftOut(element));
  const linesOf = (node: Node): readonly string[] => {
    if (!(node instanceof HTMLElement)) {
      return [node.textContent ?? ''];
    }
    if (leftOut.includes(node) || !node.checkVisibility()) {
      return [];
    }
    if (leftOut.some((place) => node.contains(place))) {
      return [...node.childNodes].flatMap((child) => linesOf(child));
    }
    // eslint-disable-next-line unicorn/prefer-dom-node-text-content -- textContent also holds what the screen hides, such as the other form of a table, and no line break
    return node.innerText.split(/[\n\t]/u);
  };
  return linesOf(main);
};

/** The values that `main` shows beside a term. Runs in the page. */
const readFacts = (main: HTMLElement): readonly Fact[] => {
  const wordsOf = (...elements: readonly (Element | null | undefined)[]): string => {
    const shown = elements.filter((element) => element instanceof HTMLElement);
    // eslint-disable-next-line unicorn/prefer-dom-node-text-content -- textContent also holds what the screen hides, such as the definition of a term
    const texts = shown.map((element) => element.innerText);
    return texts.join(' ').replaceAll(/\s+/gu, ' ').trim();
  };
  const pairOf = (element: Element): readonly [term: string, value: string] => {
    if (element instanceof HTMLTableCellElement) {
      const header = element.closest('table')?.tHead?.rows[0]?.cells[element.cellIndex];
      return [wordsOf(header), wordsOf(element)];
    }
    if (element.matches('dt')) {
      return [wordsOf(element), wordsOf(element.nextElementSibling)];
    }
    const [first, ...others] = [...element.children].filter((child) => child.checkVisibility());
    return [wordsOf(first), wordsOf(...others)];
  };
  let heading = '';
  const factsOf = (element: Element): readonly Fact[] => {
    if (element.matches('h1, h2, h3, h4')) {
      heading = wordsOf(element);
      return [];
    }
    if (element instanceof HTMLSelectElement) {
      const term = wordsOf(element.labels[0]);
      const options = [...element.options];
      return options.map(({ text }) => ({ heading, term, value: text, isOption: true }));
    }
    const [term, value] = pairOf(element);
    return [{ heading, term, value, isOption: false }];
  };
  return [...main.querySelectorAll('h1, h2, h3, h4, dt, p, td, select')]
    .filter((element) => element.checkVisibility())
    .flatMap((element) => factsOf(element));
};

const oneLine = (text: string): string => text.replaceAll(/\s+/gu, ' ').trim();

/** Reads the screen that `page` shows, once a visit has waited for it. */
export async function readScreen(page: Page): Promise<ShownScreen> {
  const main = page.getByRole('main');
  const lines = await main.evaluate(readLines, PLACES);
  const facts = await main.evaluate(readFacts);
  const controls = await main.getByRole('button').or(main.getByRole('link')).allInnerTexts();
  return {
    path: new URL(page.url()).pathname,
    language: await page.evaluate(() => globalThis.document.documentElement.lang),
    lines: lines.map((line) => oneLine(line)).filter((line) => line !== ''),
    facts,
    controls: controls.map((name) => oneLine(name)),
  };
}

/** One problem for each of `texts` that is wrong, quoted after what is wrong with it. */
const problems = (problem: string, texts: readonly string[], isWrong: Rule): readonly string[] =>
  texts.filter((text) => isWrong(text)).map((text) => `${problem}: "${text}"`);

/** The values of `screen` beside one of `terms`. */
const valuesOf = ({ facts }: ShownScreen, terms: readonly string[]): readonly string[] =>
  facts.filter(({ term }) => terms.includes(term)).map(({ value }) => value);

const hasBettingWord: Rule = (text) => {
  try {
    assertNoBettingWords(text);
    return false;
  } catch {
    return true;
  }
};

/** The lines that hold a betting word (IHM-50, VUE-02). */
export const bettingProblems: Check = ({ lines }) =>
  problems('betting word', lines, hasBettingWord);

// A verdict alone, or the old and the new one of a change in the verdict history.
const VERDICT = '(?:inconclusive|(?:possible|probable), (?:increase|decrease))';
const WRITTEN_VERDICT = new RegExp(`^(?:Before ${VERDICT} After )?${VERDICT}$`, 'u');
const VERDICT_OPTIONS = new Set<string>([
  sentence('sensitivity.allVerdicts'),
  ...(['inconclusive', 'possible', 'probable'] as const).map((l) => valueLabel('VerdictLevel', l)),
]);
const CERTAINTY = /\b(?:proven|confirmed|guaranteed)\b/iu;
const FINDING = /verdict|profile|sensitivity/iu;

/** The verdicts written otherwise than IHM-50 says, and the lines that call a finding certain. */
export const verdictProblems: Check = ({ facts, lines }) => {
  const { label: name, text } = definition('verdict');
  // The glossary of Help writes the definition of the term beside it (IHM-15), and no verdict.
  const verdicts = facts.filter(({ term, value }) => term === name && value !== text);
  const textsOf = (areOptions: boolean): readonly string[] =>
    verdicts.filter(({ isOption }) => isOption === areOptions).map(({ value }) => value);
  return [
    ...problems('verdict', textsOf(true), (option) => !VERDICT_OPTIONS.has(option)),
    ...problems('verdict', textsOf(false), (value) => !WRITTEN_VERDICT.test(value)),
    ...problems('certainty', lines, (line) => FINDING.test(line) && CERTAINTY.test(line)),
  ];
};

// The words of the labels that file 12 writes in French quotation marks. "Backtest", "Plus",
// "possible" and "probable" are left out: English has them too.
const FRENCH_LABELS = [
  'à faire|à la demande|à venir|abandonner|afficher|ajouter|alertes|annuler|archivé|aucune?|aux États-Unis|baisse',
  "brouillon|cas exclus|cas valides?|choisir|collecte|coller|compléter|confirmés?|copier|copié|coup d'envoi",
  'datation|demande|demander|démenti|détecté|détection|données|écarter|échéance|effacer|en attente|en cours',
  'enregistrer|explorer de|garantis|hausse|heure de|historiques?|hors connexion|importée|joueurs?|joué|masqués',
  'mesure du passé|méthode|mettre à jour|mot de passe|naît|non concluant|non couvert|non vérifié|ouvrir|partager',
  'pas encore|plus tard|presse sportive|pronostic|proposés|prouvés|recalcul|recalculés|réduire|refaire|réintégrer',
  '(?:lun|mar|mer|jeu|ven|sam|dim)\\. \\d+|sur \\d+|établir|retirer|rétablir|rien|saisons|suivis?|tendance|verdict probable|vérifier',
].join('|');
const FRENCH = new RegExp(String.raw`(?<!\p{L})(?:${FRENCH_LABELS})(?!\p{L})`, 'iu');

/** The lines that hold a French label (IHM-12). */
export const frenchProblems: Check = ({ lines }) =>
  problems('French', lines, (line) => FRENCH.test(line.replaceAll('’', "'")));

const SHORT_DATE = /[A-Z][a-z]{2} \d{1,2} [A-Z][a-z]{2} \d{4}/u;
const PLAYER = (['active', 'paused', 'withdrawn'] as const).map((s) => label('PlayerStatus', s));
const BACKTEST: readonly string[] = [
  label('PlayerBacktestStatus', 'never_requested'),
  label('PlayerBacktestStatus', 'request_to_do'),
  label('PlayerBacktestStatus', 'imported', { date: '<date>' }),
  label('PlayerBacktestStatus', 'supplementary_request_to_do'),
  label('PlayerBacktestStatus', 'full_redo_to_do'),
];
const TYPE: readonly string[] = [
  ...(['proposed', 'validated', 'rejected', 'withdrawn'] as const).map((s) =>
    label('EventTypeStatus', s),
  ),
  `${label('EventTypeStatus', 'withdrawn')} ${sentence('sensitivity.archived')}`,
];
const CASE = (['awaiting_game', 'measured', 'excluded', 'not_measurable'] as const).map((s) =>
  label('CaseStatus', s),
);
const CASE_OR_NONE: readonly string[] = [...CASE, sentence('interface.notInCaseYet')];
const REQUEST = (['to_do', 'imported', 'canceled'] as const).map((s) =>
  label('BacktestRequestStatus', s),
);
const BASELINE = (['final', 'provisional', 'building', 'insufficient'] as const).flatMap((s) => {
  const state = label('SeasonBaselineStatus', s);
  return [state, `${state} ${sentence('sensitivity.partialBaseline')}`];
});

const STATUS = sentence('players.status');
type StatePlace = readonly [values: readonly string[], path: RegExp, term: string, under?: string];
// The one set of each place where a state shows: the first that matches, under its heading.
const STATE_PLACES: readonly StatePlace[] = [
  [BASELINE, /^\/(?:players|cases)\/[^/]+$/u, STATUS, definition('seasonBaseline').label],
  [REQUEST, /^\/players\/[^/]+$/u, STATUS, sentence('interface.backtestRequests')],
  [PLAYER, /^\/players(?:\/|$)/u, STATUS],
  [BACKTEST, /^\/players$/u, definition('backtest').label],
  [CASE, /^\/cases\//u, STATUS],
  [TYPE, /^\/types\//u, STATUS],
  [REQUEST, /^\/backtests\//u, STATUS],
  [CASE_OR_NONE, /^\/(?:events|players)\/[^/]+$/u, definition('case').label],
];

/** The states that are no label of the set of their place, or that have no known place (VUE-08). */
export const stateProblems: Check = ({ path, facts }) =>
  facts.flatMap(({ heading, term, value, isOption }) => {
    const place = STATE_PLACES.find(
      ([, known, name, under = heading]) => known.test(path) && name === term && under === heading,
    );
    const [values = []] = place ?? [];
    const isJudged = !isOption && (values.length > 0 || term === STATUS);
    const isWrong: Rule = (state) => !values.includes(state.replace(SHORT_DATE, '<date>'));
    return problems(term, isJudged ? [value] : [], isWrong);
  });

// The digits that count nothing: the key of a test in a seeded name, the reference of a request
// or of a case, a season, and a written date with its year.
const NO_NUMBER = new RegExp(
  [
    String.raw`(?<=\p{L}[ -])[0-9a-f]{10}(?![0-9a-z])`,
    String.raw`\bREQ-\d{4}-\d{4}\b|\bcase \d+\b|\b\d{4}-\d{2}\b(?!-)`,
    String.raw`\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]* \d{4}\b`,
  ].join('|'),
  'giu',
);
const WRONG_NUMBERS: readonly (readonly [problem: string, pattern: RegExp])[] = [
  ['decimal comma', /(?<![\d,])(?![1-9]\d{0,2}(?:,\d{3})+(?![\d,]))\d+,\d/u],
  ['hyphen as a minus sign', /(?<![\p{L}\d])-\d/u],
  ['thousands without a comma', /(?<![\p{L}\d.,])(?<!\d[-/])[1-9]\d{3}(?![-/]\d{1,2}[-/])/u],
  ['12-hour clock', /\b\d{1,2}(?::\d{2})?\s?[ap]\.?m\b/iu],
  ['date in numbers', /(?<![\p{L}\d-])\d{1,4}[-/.]\d{1,2}[-/.]\d{1,4}(?!\d)/u],
];

/** The lines whose numbers, hours or dates break IHM-13 (CL-IHM-03, CL-IHM-04). */
export const numberProblems: Check = ({ lines }) =>
  WRONG_NUMBERS.flatMap(([problem, pattern]) =>
    problems(problem, lines, (line) => pattern.test(line.replaceAll(NO_NUMBER, 'x'))),
  );

const GAP_TERMS: readonly string[] = [
  definition('normalizedGap').label,
  sentence('sensitivity.meanGap'),
  definition('plausibleRange').label,
  // The mean gap and the range of the control.
  sentence('sensitivity.includingExcludedCases'),
];
// A gap followed by its status, as a line of the history of a case writes it.
const GAP_AND_STATUS = /^\S*\d\.\d+ (?:Provisional|Final)$/u;
// A number that does not round to zero without its sign, or zero with one.
const WRONG_SIGN = /(?<![\d.,+−])(?=[\d.,]*[1-9])\d[\d,]*\.\d|[+−-]0\.0+(?!\d)/u;

/** The gaps, mean gaps and range bounds without their sign, or with one on zero (CL-IHM-03). */
export const gapProblems: Check = (screen) => {
  const inHistory = screen.lines.filter((line) => GAP_AND_STATUS.test(line));
  const gaps = [...valuesOf(screen, GAP_TERMS), ...inHistory];
  return problems('sign of a gap', gaps, (gap) => WRONG_SIGN.test(gap));
};

// The zone of the shared server, which no sweep changes.
const ZONE_STATEMENT = formatZoneStatement('Europe/Paris');
const isStatement: Rule = (line) => line.includes(ZONE_STATEMENT);
// An hour after its date, without the zone that the full form names.
const SHORT_HOUR = /[A-Z][a-z]+ \d{1,2} [A-Z][a-z]+ \d{4}, \d{2}:\d{2}(?! Paris time)/u;

/** The zone stated more than once, or not above the first hour in the short form (CL-IHM-04). */
export const zoneProblems: Check = ({ lines }) => {
  const stated = lines.findIndex((line) => isStatement(line));
  const hour = lines.findIndex((line) => SHORT_HOUR.test(line));
  return [
    ...problems('zone stated again', lines.slice(stated + 1), isStatement),
    ...problems('no zone above', lines.slice(hour, hour + 1), () => stated === -1 || stated > hour),
  ];
};

const GAME_TERMS: readonly string[] = [
  sentence('statistics.nextGame'),
  definition('measuredGame').label,
  sentence('interface.derivedGame'),
  sentence('backtests.requestDeadline'),
  sentence('statistics.refetchGameField'),
];
const GAME =
  /(?<weekday>[A-Z][a-z]{2})[a-z]* \d{1,2} [A-Z][a-z]+ \d{4}, (?<hour>\d{2}):\d{2}(?: Paris time)?(?: — (?<recall>.+ in the US))?/u;
const OTHER_HOUR = /\d{2}:\d{2}(?:.*\d{2}:\d{2}| (?!Paris time)\S+(?: \S+)? time\b)/u;
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/**
 * Whether `game` recalls its US day when it differs from the day in Paris, and only then. Paris
 * is five or six hours ahead of New York: a game before 05:00 started the evening before in the
 * US, one from 07:00 on the same day, and one between the two on either.
 */
const isRecallRight: Rule = (game) => {
  const { weekday = '', hour = '07', recall } = GAME.exec(game)?.groups ?? {};
  const before = WEEKDAYS.at(WEEKDAYS.findIndex((day) => day.startsWith(weekday)) - 1) ?? '';
  return hour < '05'
    ? recall === `${before} evening in the US`
    : hour < '07' || recall === undefined;
};

/**
 * The games without the recall of their US day, or with one too many, and those that show a
 * second hour, the venue's (IHM-14, CL-IHM-07). A game whose hour is to be determined shows
 * none: 00:00 in its place has no recall.
 */
export const gameProblems: Check = (screen) => {
  const known = valuesOf(screen, GAME_TERMS);
  const others = screen.lines.filter(
    (line) => line.includes(' in the US') && known.every((game) => !game.includes(line)),
  );
  const games = [...known, ...others];
  return [
    ...problems('US day of a game', games, (game) => !isRecallRight(game)),
    ...problems('hour of the venue', games, (game) => OTHER_HOUR.test(game)),
  ];
};

const WITHDRAW = sentence('players.withdraw');
const WITHDRAWN = label('PlayerStatus', 'withdrawn');
const EVENT_WITHDRAWALS = new Set<string>([
  definition('eventWithdrawal').label,
  // The link of the event page has the title of the screen that it opens (glossary section 3).
  sentence('interface.withdrawEvent'),
]);

/**
 * On a screen of an event, a withdrawal not named "Withdraw and erase" and the state
 * "Withdrawn"; elsewhere, a bare "Withdraw" that is no player's or type's (CL-VUE-04).
 */
export const withdrawalProblems: Check = ({ path, controls, lines }) => {
  if (path.startsWith('/events/')) {
    const named = controls.filter((name) => name.startsWith(WITHDRAW));
    return [
      ...problems('withdrawal', named, (name) => !EVENT_WITHDRAWALS.has(name)),
      ...problems('state of an event', lines, (line) => line === WITHDRAWN),
    ];
  }
  const bare = /^\/(?:players|types)\//u.test(path) ? [] : [WITHDRAW];
  return problems('withdrawal', controls, (name) => bare.includes(name));
};

const CHECKS: readonly Check[] = [
  bettingProblems,
  verdictProblems,
  frenchProblems,
  stateProblems,
  numberProblems,
  gapProblems,
  zoneProblems,
  gameProblems,
  withdrawalProblems,
];

/** Every problem of a screen: none when its words and formats are right. */
export const problemsOf: Check = (screen) => CHECKS.flatMap((check) => check(screen));
