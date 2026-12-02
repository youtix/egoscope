import { describe, expect, it } from 'vitest';

import { MAX_FEED_BYTES } from './syndication';
import {
  MAX_FEED_ATTRIBUTES,
  MAX_FEED_DEPTH,
  MAX_FEED_ITEMS,
  outlineOf,
} from './syndication-outline';
import { feedIn } from './syndication-xml';

import type { XmlElement } from './syndication-outline';

const COURTSIDE = 'https://courtside.example.test/feed.xml';
const BASELINE = 'https://baseline.example.test/atom.xml';
const XML_TYPE = 'application/xml';

const bytesOf = (text: string): Uint8Array => new TextEncoder().encode(text);

/** An RSS 2.0 document whose channel holds `items`. */
const rss = (items: string): string =>
  `<rss version="2.0"><channel><title>Invented</title>${items}</channel></rss>`;

/** An RSS 2.0 document whose one item's description holds `levels` nested elements around its text. */
const nested = (levels: number): string =>
  rss(
    `<item><description>${'<em>'.repeat(levels)}Deep${'</em>'.repeat(levels)}</description></item>`,
  );

// Room left beside the repeated content for a document's root, within the byte bound.
const ROOT_BYTES = 128;
// A body up to the byte bound that stops at its first error is outlined in far less time
// than this. One that the parser reads to its end, element by element, takes about a
// second on a GitHub runner alone, and up to four in a CI shard that runs other test files
// beside it with coverage on. The longer budget leaves room for that load, and stays far
// below the 52 seconds and more that a body nested past the depth bound took without the
// stop at the first error.
const READ_BUDGET_MS = 1000;
const FULL_READ_BUDGET_MS = 10_000;
// A test that reads ten such bodies to their end, each within its budget.
const FULL_READS_TIMEOUT_MS = 100_000;

/** `unit` repeated as often as the byte bound allows beside a root. */
const filling = (unit: string): string =>
  unit.repeat(Math.floor((MAX_FEED_BYTES - ROOT_BYTES) / unit.length));

// The digits of the number that sets an attribute apart from the others of its element.
const NUMBER_DIGITS = 7;

/** `count` distinct attributes, each written by `attribute` from its number. */
const numbered = (count: number, attribute: (number: string) => string): string =>
  Array.from({ length: count }, (_, index) =>
    attribute(String(index).padStart(NUMBER_DIGITS, '0')),
  ).join('');

/** An attribute with no namespace and an empty value, named by its number. */
const plain = (number: string): string => ` a${number}=""`;
/** A namespace declaration of a prefix named by its number. */
const declaration = (number: string): string => ` xmlns:n${number}="urn:x"`;

/** An RSS 2.0 document whose second item has `count` attributes: those of the root and of the first item count apart. */
const withAttributes = (count: number): string =>
  rss(`<item a="" b=""/><item${numbered(count, plain)}><title>Many</title></item>`);

/** Distinct attributes, each written by `attribute` from its number, as many as the byte bound allows beside a root. */
function distinct(attribute: (number: string) => string): string {
  const unit = attribute('0'.repeat(NUMBER_DIGITS));
  return numbered(Math.floor((MAX_FEED_BYTES - ROOT_BYTES) / unit.length), attribute);
}

/** The errors that the outlines of `documents` count, the time they took and the bytes of the largest. */
function timed(
  documents: readonly string[],
): Readonly<{ errors: number[]; elapsedMs: number; largestBytes: number }> {
  const started = performance.now();
  const errors = documents.map((text) => outlineOf(text).errors);
  const elapsedMs = performance.now() - started;
  const largestBytes = Math.max(...documents.map((text) => bytesOf(text).byteLength));
  return { errors, elapsedMs, largestBytes };
}

/** The elements kept of a document, its root and every element kept below it, and the attributes they keep. */
function keptIn(
  element: XmlElement,
): Readonly<{ elements: number; attributes: number; characters: number }> {
  let elements = 1;
  let attributes = element.attributes.length;
  let characters = element.text.join('').length;
  for (const child of element.children) {
    const kept = keptIn(child);
    elements += kept.elements;
    attributes += kept.attributes;
    characters += kept.characters;
  }
  return { elements, attributes, characters };
}

describe('outlineOf', () => {
  it('[TRV-17] outlines a feed nested down to the depth bound, and counts each deeper element as an error', () => {
    // The nested elements sit in rss > channel > item > description.
    const around = 4;

    expect(MAX_FEED_DEPTH).toBe(64);
    expect(outlineOf(nested(MAX_FEED_DEPTH - around)).errors).toBe(0);
    expect(outlineOf(nested(MAX_FEED_DEPTH - around + 1)).errors).toBe(1);
  });

  it('[TRV-17] stops at the depth bound of an RSS or Atom document nested as deep as the byte bound allows, at once', () => {
    const levels = Math.floor((MAX_FEED_BYTES - ROOT_BYTES) / '<a></a>'.length);
    const nesting = `${'<a>'.repeat(levels)}${'</a>'.repeat(levels)}`;
    const { errors, elapsedMs, largestBytes } = timed([
      `<rss version="2.0">${nesting}</rss>`,
      `<feed xmlns="http://www.w3.org/2005/Atom">${nesting}</feed>`,
    ]);

    expect(largestBytes).toBeLessThanOrEqual(MAX_FEED_BYTES);
    expect(errors.map((count) => count > 0)).toStrictEqual([true, true]);
    expect(elapsedMs).toBeLessThan(READ_BUDGET_MS);
  });

  it('[TRV-17] outlines a start tag with as many attributes as the bound, and counts each one more as an error', () => {
    expect(MAX_FEED_ATTRIBUTES).toBe(256);
    expect(outlineOf(withAttributes(MAX_FEED_ATTRIBUTES)).errors).toBe(0);
    expect(outlineOf(withAttributes(MAX_FEED_ATTRIBUTES + 1)).errors).toBe(1);
  });

  it('[TRV-17] stops at a start tag with more attributes than the bound, at once, whether they repeat, lack their namespace or declare one', () => {
    const unbound = distinct((number) => ` p:a${number}=""`);
    const attributes = distinct(plain);
    const declarations = distinct(declaration);
    const { errors, elapsedMs, largestBytes } = timed([
      rss(`<item${filling(' a=""')}/>`),
      rss(`<item${unbound}/>`),
      rss(`<item xml:lang="fr"${attributes}/>`),
      rss(`<item${declarations}><title>Kept</title></item>`),
    ]);

    expect(largestBytes).toBeLessThanOrEqual(MAX_FEED_BYTES);
    expect(errors.map((count) => count > 0)).toStrictEqual([true, true, true, true]);
    expect(elapsedMs).toBeLessThan(READ_BUDGET_MS);
  });

  it(
    '[TRV-17] keeps only the elements, attributes and text that the reader looks up, however many a body holds, within a budget of time',
    () => {
      const atom = `<feed xmlns="http://www.w3.org/2005/Atom"><entry>${filling('<link rel="enclosure" href="/e"/>')}<link href="/a"/></entry></feed>`;
      // Each item with as many attributes, or namespace declarations, as their bound allows.
      const attributes = numbered(MAX_FEED_ATTRIBUTES - 1, plain);
      const declarations = numbered(MAX_FEED_ATTRIBUTES, declaration);
      const deeper = filling('<p>Deeper</p>');
      const inner = rss('<item><extra><title>Inner</title></extra><title>Outer</title></item>');
      const documents = [
        rss(filling('<x/>')),
        `<rss version="2.0">${filling('<channel/>')}</rss>`,
        rss(filling('<item><item/></item>')),
        rss(`<item>${filling('<title>Again</title>')}</item>`),
        rss(`<item><description>${deeper}</description></item>`),
        atom,
        `<feed xmlns="http://www.w3.org/2005/Atom"><entry>${filling('<source/>')}</entry></feed>`,
        rss(filling(`<item xml:lang="fr"${attributes}/>`)),
        rss(filling(`<item${declarations}><title>Kept</title></item>`)),
        inner,
      ];
      const outlines = documents.map((text) => {
        const started = performance.now();
        const root = outlineOf(text).feed?.root;
        const elapsedMs = performance.now() - started;
        return { kept: root === undefined ? null : keptIn(root), elapsedMs };
      });

      expect(Math.max(...documents.map((text) => bytesOf(text).byteLength))).toBeLessThanOrEqual(
        MAX_FEED_BYTES,
      );
      expect(outlines.map(({ kept }) => kept)).toStrictEqual([
        { elements: 2, attributes: 0, characters: 0 },
        { elements: 2, attributes: 0, characters: 0 },
        { elements: 2 + MAX_FEED_ITEMS, attributes: 0, characters: 0 },
        { elements: 4, attributes: 0, characters: 'Again'.length },
        // A field keeps the text of everything it holds, and none of its elements.
        { elements: 4, attributes: 0, characters: deeper.replaceAll(/<\/?p>/gu, '').length },
        { elements: 3, attributes: 1, characters: 0 },
        { elements: 3, attributes: 0, characters: 0 },
        { elements: 2 + MAX_FEED_ITEMS, attributes: MAX_FEED_ITEMS, characters: 0 },
        {
          elements: 2 + 2 * MAX_FEED_ITEMS,
          attributes: 0,
          characters: 'Kept'.length * MAX_FEED_ITEMS,
        },
        { elements: 4, attributes: 0, characters: 'Outer'.length },
      ]);
      expect(Math.max(...outlines.map(({ elapsedMs }) => elapsedMs))).toBeLessThan(
        FULL_READ_BUDGET_MS,
      );
      // The one alternate link kept is the one the reader gives, and so is the title of the item.
      expect(feedIn(bytesOf(atom), XML_TYPE, BASELINE)).toMatchObject({
        feed: { items: [{ link: 'https://baseline.example.test/a' }] },
      });
      expect(feedIn(bytesOf(inner), XML_TYPE, COURTSIDE)).toMatchObject({
        feed: { items: [{ title: 'Outer' }] },
      });
    },
    FULL_READS_TIMEOUT_MS,
  );
});
