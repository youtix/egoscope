// The documents of the syndication adapter (syndication.ts): the body of a feed's
// answer, decoded in its charset, outlined by a strict XML parser
// (syndication-outline.ts) and read as an RSS 2.0, RSS 1.0 or Atom feed (TRV-17).
import { parseTimestamp } from '@/lib/time';

import {
  ATOM_LINK,
  ATOM_SOURCE,
  ATOM_TITLE,
  EXCERPT,
  hasName,
  HREF,
  IDENTIFIER,
  LANGUAGE,
  LINK,
  PUBLISHED,
  RDF_ABOUT,
  RSS_SOURCE,
  TITLE,
  UPDATED,
  XML_BASE,
  XML_LANG,
} from './syndication-names';
import { attributeOf, outlineOf } from './syndication-outline';

import type { PressFeedsError } from './errors';
import type { Format, Name } from './syndication-names';
import type { DocumentOutline, XmlElement } from './syndication-outline';
import type { Feed, FeedItem } from './types';
import type { ParsedTimestamp } from '@/lib/time';

/**
 * The longest web address read, in characters: 8,000, the length that RFC 9110 §4.1 asks
 * every sender and recipient of HTTP to support. A longer address is no address, so that
 * the links of a feed's items weigh at most this bound each, whatever bases a document
 * declares for them (TRV-17).
 */
export const MAX_ADDRESS_CHARS = 8000;

/** What a body holds: a feed, or the failure of a body that holds none. */
export type FeedDocument =
  Readonly<{ ok: true; feed: Feed }> | Readonly<{ ok: false; error: PressFeedsError }>;

/** A body's text, and whether its bytes are text in their charset. */
type BodyText = Readonly<{ text: string; isText: boolean }>;

// The XML declaration, which may name the encoding, sits at the very start of a body.
const DECLARATION_BYTES = 200;
// ISO-8859-1, in which every byte is a character: the decoder reads it as windows-1252.
const LATIN_1 = 'latin1';
const CHARSET = /charset\s*=\s*"?(?<label>[^";\s]+)/iu;
const XML_ENCODING = /^<\?xml[^>]+encoding\s*=\s*["'](?<label>[\w.:-]+)/u;
// XML's whitespace (XML 1.0 §2.3, S), which some servers write before the XML declaration.
const LEADING_XML_SPACE = /^[\t\n\r ]+/u;
// The start tag of a syndication format's root, wherever a broken document holds it:
// `<rss`, or `<feed` or `<RDF` with a prefix or without, then XML whitespace, `>` or `/`.
// A prefix holds neither `<` nor `:`, so that one scan of a text stays linear in its length.
const SYNDICATION_ROOT_TAG = /<(?:rss|(?:[A-Z_a-z][\w.-]*:)?(?:feed|RDF))[\t\n\r />]/u;
const WEB_PROTOCOLS: ReadonlySet<string> = new Set(['http:', 'https:']);

const UNREADABLE: FeedDocument = { ok: false, error: { kind: 'unreadable' } };
const NOT_A_FEED: FeedDocument = { ok: false, error: { kind: 'not_a_feed' } };
// A body that is no text in its charset has a fatal error before its first element.
const NOT_TEXT: DocumentOutline = { feed: undefined, errors: 1 };

/** The first child of `element` that carries one of `names`, the earlier names first. */
const childOf = (element: XmlElement | undefined, names: readonly Name[]): XmlElement | undefined =>
  names
    .map((name) => element?.children.find((child) => hasName(child, name)))
    .find((child) => child !== undefined);

/** `text` without the XML whitespace it starts with: a no-break space, say, stays. */
const withoutLeadingSpace = (text: string): string => text.replace(LEADING_XML_SPACE, '');

/** `text` trimmed, or null when nothing is left. */
function trimmed(text: string | null | undefined): string | null {
  const value = text?.trim() ?? '';
  return value === '' ? null : value;
}

/** The text of `element` and of everything it holds, trimmed, or null when it has none. */
const textOf = (element: XmlElement | undefined): string | null => trimmed(element?.text.join(''));

/** The language that `element` declares, by a language element or by its `xml:lang` (COL-17). */
const languageOf = (element: XmlElement | undefined): string | null =>
  textOf(childOf(element, LANGUAGE)) ?? trimmed(attributeOf(element, XML_LANG));

const dateOf = (text: string | null): ParsedTimestamp | null => {
  const parsed = text === null ? null : parseTimestamp(text);
  return parsed?.ok === true ? parsed.timestamp : null;
};

/**
 * `text` as an absolute web address, resolved against `base`, or null when it is not
 * one, or is one longer than `MAX_ADDRESS_CHARS`: a feed's address, the target of a
 * redirect or the link of an item (COL-26, TRV-17).
 */
export function webAddress(text: string | null, base?: string): string | null {
  const url = text === null ? null : URL.parse(text.trim(), base);
  return url !== null && WEB_PROTOCOLS.has(url.protocol) && url.href.length <= MAX_ADDRESS_CHARS
    ? url.href
    : null;
}

/** `base` with the `xml:base` of each of `elements` applied in turn: one that gives no web address leaves it as it was. */
function baseOf(elements: readonly (XmlElement | undefined)[], base: string): string {
  let resolved = base;
  for (const element of elements) {
    resolved = webAddress(attributeOf(element, XML_BASE), resolved) ?? resolved;
  }
  return resolved;
}

/**
 * The address of an item: RSS's link, else Atom's alternate link, made absolute against
 * `base`, that of the elements around the item, and the `xml:base` of the item and of
 * the alternate link.
 */
function linkOf(item: XmlElement, base: string): string | null {
  const alternate = childOf(item, [ATOM_LINK]);
  const href = textOf(childOf(item, LINK)) ?? attributeOf(alternate, HREF);
  return webAddress(href, baseOf([item, alternate], base));
}

/** An item as the feed gives it, each field null when the item lacks it (COL-06, COL-17, COL-19, COL-27, CL-COL-01). */
function itemOf(item: XmlElement, base: string): FeedItem {
  const textAt = (names: readonly Name[]): string | null => textOf(childOf(item, names));
  return {
    identifier: textAt(IDENTIFIER) ?? trimmed(attributeOf(item, RDF_ABOUT)),
    link: linkOf(item, base),
    title: textAt(TITLE),
    publishedAt: dateOf(textAt(PUBLISHED)),
    updatedAt: dateOf(textAt(UPDATED)),
    language: languageOf(item),
    originOutlet: textAt(RSS_SOURCE) ?? textOf(childOf(childOf(item, [ATOM_SOURCE]), [ATOM_TITLE])),
    excerpt: textAt(EXCERPT),
  };
}

/**
 * The feed of a document in `format` at `address`: its language and its first items. The
 * bases of the root and the channel are resolved once, for all the items.
 */
function feedOf(root: XmlElement, format: Format, address: string): Feed {
  const channel = format.channel === null ? undefined : childOf(root, [format.channel]);
  const items = ((format.itemsInChannel ? channel : root)?.children ?? []).filter((child) =>
    hasName(child, format.item),
  );
  const base = baseOf([root, channel], address);
  return {
    language: languageOf(channel) ?? languageOf(root),
    items: items.map((item) => itemOf(item, base)),
  };
}

/** `bytes` as text in the encoding that `label` names, each byte that is no text in it replaced, else in ISO-8859-1, which reads every byte. */
function leniently(bytes: Uint8Array, label: string | undefined): string {
  try {
    return new TextDecoder(label).decode(bytes);
  } catch {
    return new TextDecoder(LATIN_1).decode(bytes);
  }
}

/**
 * The text of a body in the charset of its answer, else that of its XML declaration, else
 * UTF-8, and whether its bytes are text in that charset. When they are not, or when the
 * charset is one that the decoder does not know, the text is read in a decoding that
 * cannot fail, in which a feed's start tag, written in ASCII, can still be found.
 */
function decoded(bytes: Uint8Array, contentType: string | null): BodyText {
  const head = new TextDecoder(LATIN_1).decode(bytes.subarray(0, DECLARATION_BYTES));
  const label =
    CHARSET.exec(contentType ?? '')?.groups?.['label'] ??
    XML_ENCODING.exec(withoutLeadingSpace(head))?.groups?.['label'];
  try {
    // Without a label, the decoder reads UTF-8, the encoding of an XML document that names none.
    return { text: new TextDecoder(label, { fatal: true }).decode(bytes), isText: true };
  } catch {
    return { text: leniently(bytes, label), isText: false };
  }
}

/**
 * The feed that the body of an answer at `address` holds (COL-41, TRV-17), by one rule:
 * - a document that the parser reads to its end without an error is judged by its root
 *   element: the root of a syndication format is read as a feed, any other root is not a
 *   feed;
 * - a document with a parse error (bytes that are no text in its charset, which XML 1.0
 *   §4.3.3 makes a fatal error, XML that is not well-formed, a reference to an entity
 *   other than XML's five, an element nested past the depth bound, a start tag with more
 *   attributes than their bound, a name in a namespace longer than its bound) is
 *   unreadable when its text holds the start tag of a syndication format's root
 *   anywhere, and not a feed when it holds none. The parse stops at the first error, and
 *   what came before that error, such as a server's warning or a byte order mark under
 *   another charset, does not count. The text of a body that is no text in its charset
 *   is the one that a decoding that cannot fail gives.
 */
export function feedIn(
  bytes: Uint8Array,
  contentType: string | null,
  address: string,
): FeedDocument {
  const { text, isText } = decoded(bytes, contentType);
  // Whitespace before the XML declaration, which some servers write, is not the feed's.
  const { feed, errors } = isText ? outlineOf(withoutLeadingSpace(text)) : NOT_TEXT;
  if (errors > 0) {
    return SYNDICATION_ROOT_TAG.test(text) ? UNREADABLE : NOT_A_FEED;
  }
  return feed === undefined
    ? NOT_A_FEED
    : { ok: true, feed: feedOf(feed.root, feed.format, address) };
}
