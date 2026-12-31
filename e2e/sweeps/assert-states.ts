/**
 * The checks of the sweep of the states, on one screen: its empty states say why they are
 * empty and what fills them (IHM-56), its forms wait offline with the reason (IHM-58), and its
 * address, loaded again offline, shows the copy that the device keeps or says that it keeps
 * none (IHM-57). The functions named `read…` run in the page and bring back what it holds;
 * the others judge it.
 */
import { expect } from '../fixtures/sweep-test';
import { visit, WATCHED_ASSERTION_MS } from './crawl';

import type { Visit } from './crawl';
import type { Lot1Route, ObjectRoute, Seed } from './routes';
import type { Locator, Page } from '@playwright/test';

/**
 * What a check found: its problems, in the order of the document, and the name of each
 * occurrence that it met, so that a test proves that the check recognizes the one it expects.
 */
export type Findings = Readonly<{ problems: readonly string[]; met: readonly string[] }>;

/** The reason of every form that waits for the connection (IHM-58). */
export const OFFLINE_REASON = 'Unavailable offline: connect to the internet to do this.';

/** What a type without a case says, which needs its reason beside it (IHM-56). */
export const NO_CASE_YET = 'No case for this type yet';
/** Why a type derived from the calendar has no case yet. */
export const NO_CALENDAR_CASE_REASON =
  'Its events come from the calendar of the followed players, not from a backtest: they appear once a followed player has such a game.';

// The reasons that say themselves what fills the state: an action of the owner, a backtest or
// the app by itself (IHM-56). An empty state with any other reason needs a link or a button.
const SAYS_WHAT_FILLS: ReadonlySet<string> = new Set([
  'A request is imported once you paste its result on its screen.',
  'A request is canceled from its screen, when you no longer need it.',
  "A request is born when you ask for a backtest on a player's page, or when a detection, a validated, reactivated or broadened type or an incomplete import calls for one.",
  'To request a backtest, first validate an event type that research can look for. Types derived from the calendar need no backtest.',
  'A profile appears once a followed player has an event of a validated type: request a backtest from his page.',
  'No profile matches these filters: clear them to see every profile.',
  'The app has written no entry yet: it writes one at each task pass, change and refused login.',
  'No entry matches these filters: clear them to see every entry.',
  'No player has this status or matches this search. Choose another status or change the search.',
  'His events appear once a backtest result is imported for him or his schedule gives a calendar-derived one.',
  'His box scores are not read from the stats source yet: they come with the next statistics update, or ask for a refetch below.',
  'Every change you save to a validated sheet is recorded here, with its date, its kind, its reason and the content before and after.',
  'A proposed type serves no calculation until you validate it, so it has no case and no trend.',
  'A rejected proposal was never validated, so it has no version. Reopen it to validate it.',
  'The app opens an incident by itself when it meets a problem, such as a failed backup: you have nothing to do.',
  'Neither the verdict nor the profile confidence has changed since the first calculation. A later calculation that changes one of them adds a line here.',
  'No identity of the stats source has a name close to his yet. The search runs again at each statistics update.',
  'Games, seasons and players show here once the stats source is read for a followed player.',
  'The scheduled task makes the first one, and so does an update that changes the data structure.',
  "A restore made with the restore command shows here until the journal's retention ends.",
  NO_CALENDAR_CASE_REASON,
]);

type EmptyStateFacts = Readonly<{ title: string; reason: string; hasAction: boolean }>;

/**
 * The empty states of `main`: each `EmptyState`, which has no role and which its dashed frame
 * alone tells from another block, and each sentence `noCaseYet`, whose reason follows it.
 */
const readEmptyStates = (main: Element, noCaseYet: string): EmptyStateFacts[] => {
  const textOf = (element: Element | null): string => element?.textContent.trim() ?? '';
  const framed = Array.from(main.querySelectorAll('.border-dashed'), (state) => ({
    title: textOf(state.querySelector('h2, h3, h4, h5, h6')),
    reason: textOf(state.querySelector(':scope > p')),
    hasAction: state.querySelector('a[href], button:not([popovertarget])') !== null,
  }));
  const written = [...main.querySelectorAll('p')]
    .filter((sentence) => textOf(sentence) === noCaseYet)
    .map((sentence) => ({
      title: noCaseYet,
      reason: textOf(sentence.nextElementSibling),
      hasAction: false,
    }));
  return [...framed, ...written];
};

const isProblem = (problem: string | undefined): problem is string => problem !== undefined;

function emptyStateProblem({ title, reason, hasAction }: EmptyStateFacts): string | undefined {
  if (title === '') {
    return `An empty state has no title: "${reason}"`;
  }
  if (reason === '' || reason === title) {
    return `"${title}" gives no reason of its own`;
  }
  return hasAction || SAYS_WHAT_FILLS.has(reason)
    ? undefined
    : `"${title}" does not say what fills it: "${reason}"`;
}

/** A part of a screen: a heading below the title, a list or a table, or any other content. */
type Part = Readonly<
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'list'; size: number }
  | { kind: 'content' }
>;

/**
 * The parts of `main` in the order of the document, without the definitions of the glossary
 * terms, which stay closed beside their labels.
 */
const readParts = (main: Element): Part[] => {
  const wordsOf = (heading: Element): string => {
    const words = heading.cloneNode(true);
    if (words instanceof Element) {
      for (const definition of words.querySelectorAll('[popover]')) {
        definition.remove();
      }
    }
    return words.textContent?.trim() ?? '';
  };
  const partOf = (node: Node): Part | undefined => {
    if (!(node instanceof Element)) {
      return node.textContent?.trim() === '' ? undefined : { kind: 'content' };
    }
    if (node.matches('h2, h3, h4, h5, h6')) {
      return {
        kind: 'heading',
        level: Number(node.tagName.slice(1)),
        text: wordsOf(node),
      };
    }
    if (node.matches('ul, ol, dl, tbody')) {
      return { kind: 'list', size: node.childElementCount };
    }
    return node.matches('input, select, textarea, button, img, svg')
      ? { kind: 'content' }
      : undefined;
  };
  const walker = globalThis.document.createTreeWalker(
    main,
    NodeFilter.SHOW_ELEMENT + NodeFilter.SHOW_TEXT,
    (node) =>
      node instanceof Element && node.matches('[popover], template, script, style')
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_ACCEPT,
  );
  const parts: Part[] = [];
  while (walker.nextNode() !== null) {
    const { currentNode } = walker;
    const isInHeading = currentNode.parentElement?.closest('h1, h2, h3, h4, h5, h6') !== null;
    const part = isInHeading ? undefined : partOf(currentNode);
    if (part !== undefined) {
      parts.push(part);
    }
  }
  return parts;
};

/** The empty lists and tables among `parts`, and the headings that no content follows. */
function blockProblems(parts: readonly Part[]): readonly string[] {
  let title = '';
  return parts
    .map((part, index) => {
      if (part.kind === 'heading') {
        title = part.text;
        const next = parts[index + 1];
        const isAlone = next === undefined || (next.kind === 'heading' && next.level <= part.level);
        return isAlone ? `The block "${title}" holds its heading alone` : undefined;
      }
      return part.kind === 'list' && part.size === 0
        ? `A list or a table under "${title}" has no item`
        : undefined;
    })
    .filter((problem) => isProblem(problem));
}

/**
 * Checks that every empty state of `main` has a title, a reason of its own and either a link,
 * a button or a reason that says what fills it, and that no list, no table and no block is
 * empty without a word (IHM-56). A sentence or a count in place of a list is no problem. It
 * meets each empty state by its title.
 */
export async function emptyStates(main: Locator): Promise<Findings> {
  const states = await main.evaluate(readEmptyStates, NO_CASE_YET);
  const parts = await main.evaluate(readParts);
  return {
    problems: [
      ...states.map((state) => emptyStateProblem(state)).filter((problem) => isProblem(problem)),
      ...blockProblems(parts),
    ],
    met: states.map(({ title }) => title),
  };
}

type SendingButton = Readonly<{ label: string; isDisabled: boolean; reason: string }>;

/**
 * The buttons of each form of `root` that is no filter: those that send it, and the one that
 * opens its confirmation.
 */
const readForms = (root: Element): SendingButton[][] =>
  Array.from(root.querySelectorAll<HTMLFormElement>('form:not([role="search"])'), (form) =>
    [...form.elements]
      .filter((control) =>
        // A button without a type sends its form.
        control.matches(
          'button:not([type="button"], [type="reset"]), input[type="submit"], button[aria-haspopup="dialog"]',
        ),
      )
      .map((button) => ({
        label: button.textContent.trim(),
        isDisabled: button.matches(':disabled'),
        reason:
          globalThis.document
            .querySelector(`#${CSS.escape(button.getAttribute('aria-describedby') ?? 'none')}`)
            ?.textContent.trim() ?? '',
      })),
  );

function formProblems(buttons: readonly SendingButton[]): readonly string[] {
  if (buttons.length === 0) {
    return ['A form has no button that sends it or asks for its confirmation'];
  }
  return buttons
    .map(({ label, isDisabled, reason }) => {
      if (!isDisabled) {
        return `"${label}" stays active offline`;
      }
      return reason === OFFLINE_REASON
        ? undefined
        : `"${label}" is disabled without the offline reason`;
    })
    .filter((problem) => isProblem(problem));
}

/**
 * Checks, on a page without a connection, that every form of `root`, a `main` or an open
 * dialog, has each button that sends it or asks for its confirmation disabled and described by
 * the offline reason (IHM-58). A filter only reads, and is left out. It meets each form by the
 * labels of those buttons.
 */
export async function formsOffline(root: Locator): Promise<Findings> {
  const forms = await root.evaluate(readForms);
  return {
    problems: forms.flatMap((buttons) => formProblems(buttons)),
    met: forms.flat().map(({ label }) => label),
  };
}

// What the screen of the new types and that of an import say until they have read the draft of
// their answer, after the blocks that `visit` waits for.
const LOADING_DRAFT = 'Loading the draft';

/** Visits `route`, as `visit` does, and waits for the form that a draft holds back. */
export async function visitWhole(
  page: Page,
  seed: Seed,
  route: Lot1Route | ObjectRoute,
): Promise<Visit> {
  const visited = await visit(page, seed, route);
  await expect(page.getByText(LOADING_DRAFT)).toHaveCount(0, { timeout: WATCHED_ASSERTION_MS });
  return visited;
}

/**
 * Opens Help and waits until the worker of the app is active, so that it keeps `next`, the screen
 * that the test opens then. Every screen of the signed-in layout registers the worker; Help is
 * short, and is no screen that the device keeps. Before Home, it opens Home itself: the app would
 * show Help again in its place, the last screen that the owner left (CL-IHM-06).
 */
export async function openWithWorker(page: Page, next: Lot1Route): Promise<void> {
  await page.goto(next.name === 'home' ? next.address : '/help');
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
}

/** Cuts the connection, and waits until `page` says that it is offline. */
export async function cutConnection(page: Page): Promise<void> {
  await page.context().setOffline(true);
  await expect(page.getByRole('status').filter({ hasText: /^Offline —/u })).toBeVisible({
    timeout: WATCHED_ASSERTION_MS,
  });
}

// The Lot 1 screens of which the device keeps a copy (IHM-57). Any other route counts as not
// kept, so that a screen that joins them fails the sweep until it is named here.
const KEPT: ReadonlySet<string> = new Set([
  'home',
  'players',
  'player',
  'profile',
  'case',
  'request',
  'more',
]);
// The banner over a copy: "Offline — data from Thu 26 Nov 2026 at 14:03".
const OFFLINE_COPY = /^Offline — data from \w{3} \d{1,2} \w{3} \d{4} at \d{2}:\d{2}$/u;
const NOT_KEPT_MESSAGE =
  'This screen is not available offline: connect to the internet to open it.';

/** The paths of the screens of which the device keeps a copy. Runs in the page. */
const readCopies = async (): Promise<string[]> => {
  const copies = await globalThis.caches.open('egoscope-screens');
  const requests = await copies.keys();
  return requests.map((request) => new URL(request.url).pathname);
};

/** Waits until the device keeps the copy of `address`, when `route` is a kept screen. */
export async function waitForCopy(page: Page, route: Lot1Route, address: string): Promise<void> {
  if (KEPT.has(route.name)) {
    await expect
      .poll(async () => page.evaluate(readCopies), `The device kept no copy of ${address}`)
      .toContain(address);
  }
}

/**
 * Loads `address`, that of `route`, again without a connection, and expects the copy under
 * its dated banner when the screen is a kept one, or the page that says that it is not
 * available offline (IHM-57).
 */
export async function expectOfflineScreen(
  page: Page,
  route: Lot1Route,
  address: string,
): Promise<void> {
  const isKept = KEPT.has(route.name);
  await page.goto(address);
  await expect(page.getByRole('heading', { level: 1 })).toHaveAccessibleName(
    isKept ? route.heading : 'Offline',
    { timeout: WATCHED_ASSERTION_MS },
  );
  await expect(
    isKept
      ? page.getByRole('status').filter({ hasText: OFFLINE_COPY })
      : page.getByText(NOT_KEPT_MESSAGE),
  ).toBeVisible({ timeout: WATCHED_ASSERTION_MS });
}
