/**
 * The checks of an assembled screen that the accessibility watch does not make (IHM-01,
 * IHM-60, IHM-62, IHM-63): nothing wider than its box, every button and link named, the sign
 * of every figure said by a screen reader, the last action clear of the navigation bar, and
 * the words that a person sees (CA-IHM-16). Each gives the list of the problems of the
 * page as it is now, so that a test compares it with an empty list and a failure names the
 * element. The functions named `read…` run in the page, so each holds all that it calls.
 */
import type { Locator, Page } from '@playwright/test';

/** A signed figure as the screen writes it, and what is wrong with its sign, if anything. */
type SignedFigure = Readonly<{ text: string; fault: string | null; markup: string }>;

// How a visually hidden text, written for screen readers alone, is cut on purpose.
const VISUALLY_HIDDEN = 'inset(50%)';
// How much of an element's markup a problem shows, enough to find it.
const SHOWN_MARKUP = 120;
// Boxes are measured in whole pixels, their content in fractions of one.
const ROUNDING_PX = 1;
// The fields of one line whose value is free text, and the keyboards of a figure.
const TEXT_FIELDS = ['text', 'search', 'email', 'url', 'tel', 'password'];
const FIGURE_KEYBOARDS = ['numeric', 'decimal'];
// The roles that must have a name.
const NAMED_ROLES = ['button', 'link'] as const;

const OVERFLOW_SETTINGS = {
  hidden: VISUALLY_HIDDEN,
  markup: SHOWN_MARKUP,
  rounding: ROUNDING_PX,
  textFields: TEXT_FIELDS,
  figureKeyboards: FIGURE_KEYBOARDS,
};

/** The problems of width of the page. */
function readOverflows(settings: typeof OVERFLOW_SETTINGS): string[] {
  const { documentElement: root, body } = globalThis.document;
  const styleOf = (element: Element) => globalThis.getComputedStyle(element);
  const isShown = (element: Element) => styleOf(element).clipPath !== settings.hidden;
  // The value of a one-line text field is neither a figure nor a label, which IHM-60 keeps
  // whole: it never wraps, and scrolls inside its field. A figure in a field stays judged.
  const isFreeText = (element: Element) =>
    element instanceof HTMLInputElement &&
    settings.textFields.includes(element.type) &&
    !settings.figureKeyboards.includes(element.inputMode);
  const isWide = (box: Element) => box.scrollWidth > box.clientWidth + settings.rounding;
  // An ellipsis at the end of a line, or at the end of the last line that a clamp leaves.
  const isCut = (box: Element) => {
    const { textOverflow, webkitLineClamp } = styleOf(box);
    const isClamped =
      webkitLineClamp !== 'none' && box.scrollHeight > box.clientHeight + settings.rounding;
    return isClamped || (textOverflow === 'ellipsis' && isWide(box));
  };
  // The innermost element that leaves the box, or the box itself when its own text does.
  const causeOf = (box: Element) => {
    const edge = box.getBoundingClientRect().right + settings.rounding;
    const leaving = [...box.querySelectorAll('*')].filter(
      (element) => isShown(element) && element.getBoundingClientRect().right > edge,
    );
    return leaving.at(-1) ?? box;
  };
  const written = (element: Element) => element.outerHTML.slice(0, settings.markup);
  const boxes = [...body.querySelectorAll('*')].filter((box) => isShown(box) && !isFreeText(box));
  const problems = boxes.flatMap((box) => {
    if (isCut(box)) {
      return `cut by an ellipsis: ${written(box)}`;
    }
    return isWide(box) ? `wider than its box: ${written(causeOf(box))}` : [];
  });
  const isScrolling = root.scrollWidth > root.clientWidth;
  return [...new Set([...(isScrolling ? ['the page scrolls sideways'] : []), ...problems])];
}

/** The signed figures that the page shows, in its order. */
function readSignedFigures(markup: number): SignedFigure[] {
  // A gap written with the ASCII hyphen, which no digit, letter or separator precedes, as
  // one does in a date.
  const asciiGap = /(?<![\w.,])-\d[\d,]*\.\d/u;
  const signed = /[+\u{2212}]\d/u;
  const figureOf = (element: Element) => {
    const text = [...element.childNodes]
      .filter((node) => node.nodeType === Node.TEXT_NODE)
      .map((node) => node.textContent)
      .join('')
      .trim();
    const hidden = element.closest('[aria-hidden="true"]');
    // A sign hidden alone stands beside its digits: they are read together.
    const figure = hidden?.parentElement?.textContent ?? text;
    if (!/[+\u{2212}-]/u.test(text) || !(signed.test(figure) || asciiGap.test(figure))) {
      return [];
    }
    const written = asciiGap.test(text) ? 'gap written with the ASCII hyphen' : null;
    const fault = hidden === null ? written : 'sign hidden from screen readers';
    return { text, fault, markup: element.outerHTML.slice(0, markup) };
  };
  return [...globalThis.document.body.querySelectorAll('*')]
    .filter((element) => element.checkVisibility({ visibilityProperty: true }))
    .flatMap((element) => figureOf(element));
}

/** Scrolls the page to its end, and says what keeps its last action out of reach. */
function readLastAction(markup: number): string[] {
  const { document } = globalThis;
  globalThis.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' });
  const displayed = (selector: string) =>
    [...document.querySelectorAll(selector)].filter((element) =>
      element.checkVisibility({ visibilityProperty: true }),
    );
  // A long list has a second navigation, inside `main`, between its pages.
  const bar = displayed('nav:not(main nav)')[0]?.getBoundingClientRect();
  if (bar === undefined) {
    return ['no navigation bar'];
  }
  const last = displayed('main :is(button, a[href])').at(-1);
  if (last === undefined) {
    return [];
  }
  const box = last.getBoundingClientRect();
  const isUnderTheBar =
    box.left < bar.right && box.right > bar.left && box.top < bar.bottom && box.bottom > bar.top;
  return isUnderTheBar ? [`under the navigation bar: ${last.outerHTML.slice(0, markup)}`] : [];
}

/** The texts of `element` that a person does not see whole, in their order. */
function readUnseen(element: Element, rounding: number): string[] {
  const { document } = globalThis;
  const isWithin = (box: DOMRect, frame: DOMRect) =>
    box.left >= frame.left - rounding &&
    box.right <= frame.right + rounding &&
    box.top >= frame.top - rounding &&
    box.bottom <= frame.bottom + rounding;
  // Whether `holder`, an element around a text whose box is `box`, leaves the text whole.
  const isLeaving = (holder: Element, box: DOMRect) => {
    const { clipPath, overflow } = globalThis.getComputedStyle(holder);
    const isCutting = /hidden|clip/u.test(overflow);
    return clipPath === 'none' && (!isCutting || isWithin(box, holder.getBoundingClientRect()));
  };
  const isSeen = (text: Node) => {
    const range = document.createRange();
    range.selectNodeContents(text);
    const box = range.getBoundingClientRect();
    const holders: Element[] = [];
    for (let holder = text.parentElement; holder !== null; holder = holder.parentElement) {
      holders.push(holder);
    }
    return (
      holders[0]?.checkVisibility({ visibilityProperty: true, opacityProperty: true }) === true &&
      box.width > rounding &&
      isWithin(box, document.documentElement.getBoundingClientRect()) &&
      holders.every((holder) => isLeaving(holder, box))
    );
  };
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const texts: Node[] = [];
  while (walker.nextNode() !== null) {
    texts.push(walker.currentNode);
  }
  return texts
    .filter((text) => text.textContent?.trim() !== '' && !isSeen(text))
    .map((text) => text.textContent?.trim() ?? '');
}

/**
 * What the page shows wider than its box: the page itself, when it scrolls sideways, and each
 * text, figure or block that leaves its box or ends in an ellipsis, apart from the texts
 * hidden for screen readers and the free text of a one-line field (IHM-01, IHM-60). It judges
 * the width alone, and the height where lines are clamped: a text folded behind its button is
 * whole. It does not see a text that leaves its box on the left, such as a line aligned to the
 * end of its box, since a box scrolls to its right alone.
 */
export async function overflows(page: Page): Promise<readonly string[]> {
  return page.evaluate(readOverflows, OVERFLOW_SETTINGS);
}

/** The signed figures that the page shows, those that the check of the names judges (IHM-62). */
export async function signedFigures(page: Page): Promise<readonly SignedFigure[]> {
  return page.evaluate(readSignedFigures, SHOWN_MARKUP);
}

/**
 * What a screen reader cannot say of the page: a visible button or link without an accessible
 * name, a figure whose sign is hidden from it, and a gap written with the ASCII hyphen in
 * place of the minus sign (IHM-62, CL-IHM-03).
 */
export async function unspoken(page: Page): Promise<readonly string[]> {
  const problems: string[] = [];
  for (const role of NAMED_ROLES) {
    const nameless = await page
      .getByRole(role, { name: /^\s*$/u })
      .filter({ visible: true })
      .evaluateAll(
        (elements, length) => elements.map((element) => element.outerHTML.slice(0, length)),
        SHOWN_MARKUP,
      );
    problems.push(...nameless.map((markup) => `${role} without a name: ${markup}`));
  }
  const figures = await signedFigures(page);
  return [
    ...problems,
    ...figures.flatMap(({ fault, markup }) => (fault === null ? [] : `${fault}: ${markup}`)),
  ];
}

/**
 * What keeps the last button or link of `main`, when it has one, out of reach once the page is
 * scrolled to its end: the navigation bar over it (IHM-01, IHM-63). A page without the bar, or
 * whose bar is not displayed, is a problem too, since nothing was then compared.
 */
export async function unreachable(page: Page): Promise<readonly string[]> {
  return page.evaluate(readLastAction, SHOWN_MARKUP);
}

/**
 * The texts of `words` that no one sees whole: not displayed, transparent, cut by a box or a
 * clip as a text for screen readers alone is, or out of the page. A text counts by its own box,
 * where Playwright's `toBeVisible` judges the element that `words` finds, whose other texts may
 * be shown, and takes a box of one pixel as visible (IHM-61, CA-IHM-16).
 */
export async function unseen(words: Locator): Promise<readonly string[]> {
  return words.evaluate(readUnseen, ROUNDING_PX);
}
