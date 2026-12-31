/**
 * The links of the screens (IHM-17): the rule that the name of an object leads to a screen,
 * which the sweeps run on every route, and the move to the next page of a list (IHM-18).
 *
 * A mention is the name of a player or of a type, or the reference of a request, in what
 * `<main>` shows. It leads to a screen when it stands in a link, or when a list item or an
 * article around it, however far, holds a link to the screen of an object: in a list of
 * requests, the name of the player opens the request, whose page opens the player. A row of
 * facts, a card and a section are no item, since they group what belongs to several objects.
 *
 * What the screen does not show, such as the content of a closed disclosure, is neither judged
 * nor counted: a test that wants it judged opens it first.
 */
import { z } from 'zod';

import { expect } from '../fixtures/sweep-test';
import { LOT_1_ROUTES, OBJECT_ROUTES } from './routes';

import type { ObjectRoute } from './routes';
import type { Page } from '@playwright/test';

/** An object that a screen may name: its kind, and the name or the reference that it goes by. */
export type CitedObject = Readonly<{ kind: 'player' | 'type' | 'request'; name: string }>;

/** What the rule found: the name of each mention, and those that lead nowhere, with their text. */
export type Mentions = Readonly<{ met: readonly string[]; leadNowhere: readonly string[] }>;

/** A place whose mentions the rule leaves out: the addresses, the elements and their whole text. */
type LeftOut = Readonly<{ address: string; selector: string; text: string }>;

/** What the page is asked: each pattern is the source of a regular expression. */
type Question = Readonly<{
  names: readonly Readonly<{ name: string; pattern: string }>[];
  edge: string;
  objectAddress: string;
  leftOut: readonly LeftOut[];
}>;

// What stands for the edge of an element in the text that the patterns read: a character of the
// private use area, which no screen writes. A name may end there ("Orson Tillbury<span>Paused"),
// and may go across it ("Orson <b>Tillbury</b>").
const EDGE = '\u{E000}';

const ANYTHING = '';
const LEFT_OUT: readonly LeftOut[] = [
  // The title says which screen this is: the owner is on it already.
  { address: ANYTHING, selector: 'h1', text: ANYTHING },
  // A choice of a form is a value to pick, which a link would take the owner away from.
  { address: ANYTHING, selector: 'select, label', text: ANYTHING },
  // A confirmation asks one question about the object of the screen behind it.
  { address: ANYTHING, selector: 'dialog', text: ANYTHING },
  // The prompt is a text to copy as it is written (IHM-27).
  { address: '^/backtests/', selector: '#request-prompt', text: ANYTHING },
  // An entry leads to its object by the link below its sentence, not by each word (IHM-38).
  { address: String.raw`^/journal\?(?:.*&)?entry=`, selector: 'p:has(+ a)', text: ANYTHING },
  // The count of the profiles kept repeats the choice of the form (IHM-49).
  {
    address: String.raw`^/profiles(?:\?|$)`,
    selector: 'p',
    text: String.raw`^[\d,]+ ".+" profiles? of [\d,]+$`,
  },
];

// The marks between the parts of an address.
const ADDRESS_MARKS = /(?<mark>[/?=&])/u;
const escaped = (text: string): string => text.replaceAll(/[$()*+.?[\\\]^{|}]/gu, String.raw`\$&`);

/** The pattern of the addresses of `route`: the parts that change with the object are free. */
function addressPattern({ address, unknownAddress }: ObjectRoute): string {
  const others = unknownAddress.split(ADDRESS_MARKS);
  const parts = address
    .split(ADDRESS_MARKS)
    .map((part, index) => (part === others[index] ? escaped(part) : '[^/?=&]+'));
  const nextMark = address.includes('?') ? '&' : '[?]';
  return `${parts.join('')}(?:${nextMark}.*)?`;
}

/** The pattern of the address of an object's screen, which a list or a screen without an object never has. */
function objectAddressPattern(): string {
  const objects = `(?:${OBJECT_ROUTES.map((route) => addressPattern(route)).join('|')})$`;
  // The addresses that the form of an object's would take, such as /players/new.
  const others = LOT_1_ROUTES.filter((route) => !('seededAddress' in route))
    .map(({ address }) => address)
    .filter((address) => new RegExp(`^${objects}`, 'u').test(address));
  const notObjects = others.map((address) => escaped(address)).join('|');
  return `^(?!(?:${notObjects})(?:[?]|$))${objects}`;
}

/** Runs in the page: judges each mention of the names asked in what its `<main>` shows. */
function judge({ names, edge, objectAddress, leftOut }: Question): Mentions {
  const { document, location } = globalThis;
  const here = `${location.pathname}${location.search}`;
  const anObject = new RegExp(objectAddress, 'u');
  const shown = [...document.querySelectorAll('main, main *')].filter((element) =>
    element.checkVisibility(),
  );
  const places = leftOut.filter(({ address }) => new RegExp(address, 'u').test(here));
  const isLeftOut = (element: Element) =>
    places.some(({ selector, text }) => {
      const place = element.closest(selector);
      return place !== null && new RegExp(text, 'u').test(place.textContent.trim());
    });
  // The text of a node with the edges of its elements, and without the comments that React leaves.
  const textOf = (node: Node): string => {
    if (node instanceof Element) {
      return `${edge}${[...node.childNodes].map((child) => textOf(child)).join('')}${edge}`;
    }
    return node instanceof Text ? node.data : '';
  };
  // The text of an element without that of a child that holds the name: the child is judged.
  const isNaming = (element: Element, name: RegExp) =>
    name.test(
      [...element.childNodes]
        .map((node) => ({ node, text: textOf(node) }))
        .map(({ node, text }) => (node instanceof Element && name.test(text) ? '\n' : text))
        .join(''),
    );
  // An address of this very page, such as that of a part of it, leads nowhere.
  const isToObject = ({ origin, pathname, search }: HTMLAnchorElement) =>
    origin === location.origin &&
    `${pathname}${search}` !== here &&
    anObject.test(`${pathname}${search}`);
  const isInLinkedItem = (element: Element): boolean => {
    const item = element.closest('li, article');
    return (
      item !== null &&
      ([...item.querySelectorAll<HTMLAnchorElement>('a[href]')].some((link) => isToObject(link)) ||
        (item.parentElement !== null && isInLinkedItem(item.parentElement)))
    );
  };
  const mentions = names.flatMap(({ name, pattern }) =>
    shown
      .filter((element) => isNaming(element, new RegExp(pattern, 'u')) && !isLeftOut(element))
      .map((element) => ({ name, element })),
  );
  return {
    met: mentions.map(({ name }) => name),
    leadNowhere: mentions
      .filter(({ element }) => element.closest('a[href]') === null && !isInLinkedItem(element))
      .map(({ element }) => element.textContent.trim()),
  };
}

/** The pattern of the whole name `name`, elements inside it or not: "Media storm" is no part of "Media storms". */
function namePattern(name: string): string {
  const edges = `${EDGE}*`;
  const characters = [...name.matchAll(/./gsu)].map(([character]) => escaped(character));
  return String.raw`(?<![\p{L}\p{N}])${characters.join(edges)}(?![\p{L}\p{N}])`;
}

/** The mentions of `objects` in what the screen of `page` shows, and those that lead nowhere (IHM-17). */
export async function mentionsOf(page: Page, objects: readonly CitedObject[]): Promise<Mentions> {
  return page.evaluate(judge, {
    names: objects.map(({ name }) => ({ name, pattern: namePattern(name) })),
    edge: EDGE,
    objectAddress: objectAddressPattern(),
    leftOut: LEFT_OUT,
  });
}

const NAMED = z.object({ name: z.string() }).optional();
// The objects that a per-caller scenario may answer, under the names that the scenarios give them.
const SEEDED_OBJECTS = z.object({
  player: NAMED,
  eventType: NAMED,
  type: NAMED,
  request: z.object({ reference: z.string() }).optional(),
});

/** The player, the type and the request that `answer`, what a per-caller scenario wrote, names. */
export function objectsIn(answer: unknown): readonly CitedObject[] {
  const { player, eventType, type, request } = SEEDED_OBJECTS.parse(answer);
  const found = [
    { kind: 'player', name: player?.name },
    { kind: 'type', name: (eventType ?? type)?.name },
    { kind: 'request', name: request?.reference },
  ] as const;
  return found.flatMap(({ kind, name }) => (name === undefined ? [] : { kind, name }));
}

/**
 * Follows the link "Next page" of the list of `page`, waits for its address and gives it; null
 * on the last page, which has no such link. It waits for the list first, which comes after the
 * rest of the screen and with its links: before it, no link would pass for the last page.
 */
export async function turnPage(page: Page): Promise<string | null> {
  const main = page.getByRole('main');
  await expect(main.getByRole('listitem').first()).toBeVisible();
  const next = main.getByRole('link', { name: 'Next page' });
  if ((await next.count()) === 0) {
    return null;
  }
  const address = new URL((await next.getAttribute('href')) ?? '', page.url()).href;
  await next.click();
  await expect(page).toHaveURL(address);
  return address;
}
