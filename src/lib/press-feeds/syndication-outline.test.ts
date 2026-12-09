import { describe, expect, it } from 'vitest';

import { MAX_FEED_BYTES } from './syndication';
import {
  MAX_FEED_ATTRIBUTES,
  MAX_FEED_DEPTH,
  MAX_FEED_ITEMS,
  MAX_NAMESPACE_CHARS,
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
// A body that stops at its first error is outlined in far less time than this. One that the
// parser reads to its end, element by element, takes about a second on a GitHub runner
// alone, and up to four in a CI shard that runs other test files beside it with coverage
// on. The longer budget leaves room for that load.
const READ_BUDGET_MS = 1000;
const FULL_READ_BUDGET_MS = 10_000;
// A test that reads eleven such bodies to their end, each within its budget.
const FULL_READS_TIMEOUT_MS = 110_000;
// A hostile body of an eighth of the byte bound. With its bounds, the parse stops within a
// slice of it, as it does within a slice of a body of the byte bound, which the test of the
// stop at the first error proves. Without one of them, it holds the parser for a second or
// more, where a body of the byte bound would hold it for minutes: the test fails by its
// assertions or its budget instead of holding the run.
const HOSTILE_BYTES = MAX_FEED_BYTES / 8;
// Elements nested far past the depth bound. Without the bound or the stop at the first
// error, the parser's cost grows faster than the square of the depth: two bodies of these
// take about five seconds, where two bodies of the byte bound would take an hour.
const HOSTILE_LEVELS = 16_000;
// A namespace longer than the 16,383 characters past which V8 hashes a string by its length
// alone, and one long enough that a single start tag of prefixed attributes in it would
// cost seconds to check without the bound.
const HASHED_BY_LENGTH_CHARS = 16_400;
const LONG_NAMESPACE_CHARS = 400_000;
// Start tags of prefixed attributes in a namespace of the first length: about two seconds
// without the bound.
const PREFIXED_TAGS = 40;
// Room for a pause, of the garbage collector or of a loaded machine, in one of two reads
// that do the same work, and not in the other.
const PAUSE_MS = 250;

/** `unit` repeated as often as `bytes` allow beside a root. */
const filling = (unit: string, bytes = MAX_FEED_BYTES): string =>
  unit.repeat(Math.floor((bytes - ROOT_BYTES) / unit.length));

// The digits of the number that sets an attribute apart from the others of its element.
const NUMBER_DIGITS = 7;

/** `count` distinct attributes, each written by `attribute` from its number. */
const numbered = (count: number, attribute: (number: string) => string): string =>
  Array.from({ length: count }, (_, index) =>
    attribute(String(index).padStart(NUMBER_DIGITS, '0')),
  ).join('');

/** An attribute with no namespace and an empty value, named by its number. */
const plain = (number: string): string => ` a${number}=""`;
/** An attribute with the prefix `p` and an empty value, named by its number. */
const prefixed = (number: string): string => ` p:a${number}=""`;
/** A namespace declaration of a prefix named by its number. */
const declaration = (number: string): string => ` xmlns:n${number}="urn:x"`;

/** An RSS 2.0 document whose second item has `count` attributes: those of the root and of the first item count apart. */
const withAttributes = (count: number): string =>
  rss(`<item a="" b=""/><item${numbered(count, plain)}><title>Many</title></item>`);

/** Distinct attributes, each written by `attribute` from its number, as many as a hostile body allows beside a root. */
function distinct(attribute: (number: string) => string): string {
  const unit = attribute('0'.repeat(NUMBER_DIGITS));
  return numbered(Math.floor((HOSTILE_BYTES - ROOT_BYTES) / unit.length), attribute);
}

/** A namespace name of `length` characters. */
const namespaceOf = (length: number): string => `urn:${'n'.repeat(length - 'urn:'.length)}`;

/** A start tag with as many attributes as their bound allows, all prefixed but one. */
const PREFIXED_TAG = `<x${numbered(MAX_FEED_ATTRIBUTES - 1, prefixed)}/>`;

/** An RSS 2.0 document whose root declares the prefix `p` of a namespace of `length` characters, and whose channel holds `tags`. */
const declaring = (length: number, tags: string): string =>
  `<rss version="2.0" xmlns:p="${namespaceOf(length)}"><channel>${tags}</channel></rss>`;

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

/** The links of the items that `bytes` give, or the error of a body that gives none, and the time the read took. */
function timedFeed(bytes: Uint8Array): Readonly<{ links: unknown; elapsedMs: number }> {
  const started = performance.now();
  const document = feedIn(bytes, XML_TYPE, COURTSIDE);
  const elapsedMs = performance.now() - started;
  return {
    links: document.ok ? document.feed.items.map((item) => item.link) : document.error,
    elapsedMs,
  };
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

/** The text of every title kept in `element`, in the document's order. */
const titlesIn = (element: XmlElement): string[] =>
  element.local === 'title'
    ? [element.text.join('')]
    : element.children.flatMap((child) => titlesIn(child));

describe('outlineOf', () => {
  it('[TRV-17] outlines a feed nested down to the depth bound, and counts each deeper element as an error', () => {
    // The nested elements sit in rss > channel > item > description.
    const around = 4;

    expect(MAX_FEED_DEPTH).toBe(64);
    expect(outlineOf(nested(MAX_FEED_DEPTH - around)).errors).toBe(0);
    expect(outlineOf(nested(MAX_FEED_DEPTH - around + 1)).errors).toBe(1);
  });

  it('[TRV-17] stops after the slice of its first error, and keeps nothing that comes later', () => {
    // The late item comes 8,192 characters after the error, past the slice of a few
    // thousand characters at the end of which the parse stops.
    const document = rss(
      `<item><title>Early</title></item>&x;${'<x/>'.repeat(2048)}<item><title>Late</title></item>`,
    );
    const { feed, errors } = outlineOf(document);

    expect(errors).toBeGreaterThan(0);
    expect(feed === undefined ? [] : titlesIn(feed.root)).toStrictEqual(['Early']);
  });

  it('[TRV-17] stops at the depth bound of an RSS or Atom document nested thousands of levels deep, at once', () => {
    const nesting = `${'<a>'.repeat(HOSTILE_LEVELS)}${'</a>'.repeat(HOSTILE_LEVELS)}`;
    const { errors, elapsedMs } = timed([
      `<rss version="2.0">${nesting}</rss>`,
      `<feed xmlns="http://www.w3.org/2005/Atom">${nesting}</feed>`,
    ]);

    expect(errors.map((count) => count > 0)).toStrictEqual([true, true]);
    expect(elapsedMs).toBeLessThan(READ_BUDGET_MS);
  });

  it('[TRV-17] outlines a start tag with as many attributes as the bound, and counts each one more as an error', () => {
    expect(MAX_FEED_ATTRIBUTES).toBe(256);
    expect(outlineOf(withAttributes(MAX_FEED_ATTRIBUTES)).errors).toBe(0);
    expect(outlineOf(withAttributes(MAX_FEED_ATTRIBUTES + 1)).errors).toBe(1);
  });

  it('[TRV-17] stops at a start tag with more attributes than the bound, at once, whether they repeat, lack their namespace or declare one', () => {
    const { errors, elapsedMs } = timed([
      rss(`<item${filling(' a=""', HOSTILE_BYTES)}/>`),
      rss(`<item${distinct(prefixed)}/>`),
      rss(`<item xml:lang="fr"${distinct(plain)}/>`),
      rss(`<item${distinct(declaration)}><title>Kept</title></item>`),
    ]);

    expect(errors.map((count) => count > 0)).toStrictEqual([true, true, true, true]);
    expect(elapsedMs).toBeLessThan(READ_BUDGET_MS);
  });

  it('[TRV-17] outlines names in a namespace as long as the bound, and counts each name in a longer one as an error', () => {
    const item = (length: number): string =>
      rss(`<item xmlns:p="${namespaceOf(length)}" p:a=""><p:b/></item>`);
    const longer = namespaceOf(MAX_NAMESPACE_CHARS + 1);

    expect(MAX_NAMESPACE_CHARS).toBe(256);
    expect(outlineOf(item(MAX_NAMESPACE_CHARS)).errors).toBe(0);
    expect(outlineOf(item(MAX_NAMESPACE_CHARS + 1)).errors).toBeGreaterThan(0);
    // A namespace that no name is in is no error.
    expect(outlineOf(rss(`<item xmlns:p="${longer}"/>`)).errors).toBe(0);
    expect(feedIn(bytesOf(`<feed xmlns="${longer}"/>`), XML_TYPE, BASELINE)).toStrictEqual({
      ok: false,
      error: { kind: 'unreadable' },
    });
  });

  it('[TRV-17] stops at the first name in a namespace longer than the bound, at once, however many attributes are in it', () => {
    const { errors, elapsedMs } = timed([
      declaring(HASHED_BY_LENGTH_CHARS, PREFIXED_TAG.repeat(PREFIXED_TAGS)),
      declaring(LONG_NAMESPACE_CHARS, PREFIXED_TAG),
    ]);

    expect(errors.map((count) => count > 0)).toStrictEqual([true, true]);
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
        // Start tags of prefixed attributes in a namespace as long as the bound.
        declaring(MAX_NAMESPACE_CHARS, filling(PREFIXED_TAG)),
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
        { elements: 2, attributes: 0, characters: 0 },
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

describe('feedIn, against hostile bodies', () => {
  it('[TRV-17] [COL-41] stops at the first error of a body full of them, then looks for the start tag of a feed in one scan of its text', () => {
    const documents = [
      `<rss version="2.0">${filling('&x;', HOSTILE_BYTES)}</rss>`,
      `<rss version="2.0">${filling('</>', HOSTILE_BYTES)}</rss>`,
      `${filling('</>', HOSTILE_BYTES)}<rss version="2.0"/>`,
      `${filling('</>', HOSTILE_BYTES)}<html><body/></html>`,
      // A prefix at every `<`, and a name as long as the hostile body allows after one.
      filling('<a:', HOSTILE_BYTES),
      `<${'a'.repeat(HOSTILE_BYTES - ROOT_BYTES)}`,
    ].map((text) => bytesOf(text));
    const started = performance.now();
    const kinds = documents.map((bytes) => {
      const document = feedIn(bytes, XML_TYPE, COURTSIDE);
      return document.ok ? 'read' : document.error.kind;
    });
    const elapsedMs = performance.now() - started;

    expect(kinds).toStrictEqual([
      'unreadable',
      'unreadable',
      'unreadable',
      'not_a_feed',
      'not_a_feed',
      'not_a_feed',
    ]);
    expect(elapsedMs).toBeLessThan(READ_BUDGET_MS);
  });

  it('[TRV-17] [COL-26] resolves the bases of the root and the channel once for all the items, however long they are', () => {
    const link = 'https://courtside.example.test/a';
    const item = `<item><link>${link}</link></item>`;
    // A base of a mebibyte on the root and on the channel, longer than the address bound and
    // so no base: the parser reads it once, and the address parser reads it once.
    const base = `https://mirror.example.test/${'a'.repeat(MAX_FEED_BYTES / 4)}`;
    const feedOf = (items: number): Uint8Array =>
      bytesOf(
        `<rss version="2.0" xml:base="${base}"><channel xml:base="${base}">${item.repeat(items)}</channel></rss>`,
      );
    const one = timedFeed(feedOf(1));
    const all = timedFeed(feedOf(MAX_FEED_ITEMS));

    expect(all.links).toStrictEqual(Array.from({ length: MAX_FEED_ITEMS }, () => link));
    // Resolved again for each item, the bases would cost the read tens of times more.
    expect(all.elapsedMs).toBeLessThan(2 * one.elapsedMs + PAUSE_MS);
  });
});
