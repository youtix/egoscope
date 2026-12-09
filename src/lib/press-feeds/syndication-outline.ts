// The outline of a feed's document (syndication-xml.ts): its syndication root and the
// elements below it that the reader looks up, kept as a strict XML parser meets them
// (TRV-17). The parser reads no DTD and knows only the five entities that XML predefines,
// so that a stranger's document can neither make it fetch an entity nor expand one. It
// stops at the first error, an element nested past a bound, a start tag with more
// attributes than a bound and a name in a namespace longer than a bound included, and
// keeps only the elements and attributes that the reader looks up, among them the first
// items of a feed, up to a bound.
import { SaxesParser } from 'saxes';

import {
  ATOM_LINK,
  ATOM_SOURCE,
  ATOM_TITLE,
  ATTRIBUTES,
  FIELDS,
  FORMATS,
  hasName,
  LANGUAGE,
  REL,
} from './syndication-names';

import type { Format, Name } from './syndication-names';
import type { SaxesAttributeNS, SaxesTagNS } from 'saxes';

/** The most items read of one feed: its first ones, in the feed's order (COL-46). */
export const MAX_FEED_ITEMS = 500;

/**
 * The deepest nesting of elements read, the root at depth 1: a feed nests four or five,
 * the XHTML of an Atom summary a few more, and a deeper document is unreadable (TRV-17).
 * The parser's cost for each element grows with its depth, so the bound keeps the read
 * of a body of up to the byte bound short.
 */
export const MAX_FEED_DEPTH = 64;

/**
 * The most attributes of one start tag, its namespace declarations included: an element
 * of a feed carries a few, its root a few dozen declarations, and a start tag with more
 * is unreadable (TRV-17). The parser checks the attributes of a start tag only at its
 * end, where it builds an error for each duplicate and for each unbound prefix, so the
 * bound keeps the read of a body of up to the byte bound short.
 */
export const MAX_FEED_ATTRIBUTES = 256;

/**
 * The longest namespace name that a name of a document may be in, in characters: a
 * feed's namespaces are a few dozen characters long, and a name in a longer one is an
 * error (TRV-17). The parser checks the attributes of a start tag for duplicates by a key
 * that spells out the namespace of each prefixed one, so a long namespace, declared once
 * and used by every attribute of many start tags, would cost its length at each, and its
 * square at each start tag once V8 no longer hashes a key that long by its characters.
 */
export const MAX_NAMESPACE_CHARS = 256;

// The characters given to the parser at a time: a handler cannot stop the parser within
// a write, so a document that fails, by an error or by a bound, is dropped at the end of
// the slice in which it does, a few thousand characters later. The parser then builds no
// error for the attributes of a start tag that it has not read to its end.
const PARSE_SLICE_CHARS = 4096;

/** What a kept element is to the reader. A field is the one kind that keeps its text. */
type Role = 'root' | 'channel' | 'item' | 'source' | 'field';

/** An element that the reader looks up in a parent: its name, its role, how many of it the parent keeps, and which. */
type Lookup = Readonly<{ name: Name; role: Role; most: number; accepts?: Accepts }>;
type Accepts = (element: XmlElement) => boolean;

/**
 * A kept element: its name, its role, the attributes that the reader looks up, its kept
 * elements and how many it kept of each lookup, and, for a field, the text of everything
 * it holds.
 */
export type XmlElement = Readonly<{
  uri: string;
  local: string;
  role: Role;
  attributes: readonly SaxesAttributeNS[];
  children: XmlElement[];
  counts: Map<Lookup, number>;
  text: string[];
}>;

/** A document in a syndication format: its root, as far as it is kept, and its format. */
type KeptFeed = Readonly<{ root: XmlElement; format: Format }>;

/** The outline of a document: its syndication root and what is kept below it, if it has one, and the errors met. */
export type DocumentOutline = Readonly<{ feed: KeptFeed | undefined; errors: number }>;

/** The value of the attribute `name` that `element` keeps, or null when it keeps none (TRV-17). */
export function attributeOf(element: XmlElement | undefined, name: Name): string | null {
  return element?.attributes.find((attribute) => hasName(attribute, name))?.value ?? null;
}

/** The first element of a name in a parent, in `role`. */
const first =
  (role: Role) =>
  (name: Name): Lookup => ({ name, role, most: 1 });
const isAlternate = (link: XmlElement): boolean =>
  (attributeOf(link, REL) ?? 'alternate') === 'alternate';

/**
 * What the reader looks up in the kept elements of a document in `format`, by their role:
 * in the root and the channel, the channel, the items up to the bound (COL-46) and the
 * language; in an item, the first element of each name of a field, the first alternate
 * link and the source; in a source, its title. A field keeps no element.
 */
function lookupsOf({ channel, item, itemsInChannel }: Format): Partial<Record<Role, Lookup[]>> {
  const items: Lookup[] = [{ name: item, role: 'item', most: MAX_FEED_ITEMS }];
  const channels = channel === null ? [] : [first('channel')(channel)];
  const languages = LANGUAGE.map(first('field'));
  return {
    root: [...channels, ...(itemsInChannel ? [] : items), ...languages],
    channel: [...(itemsInChannel ? items : []), ...languages],
    item: [
      ...FIELDS.flat().map(first('field')),
      { name: ATOM_LINK, role: 'field', most: 1, accepts: isAlternate },
      first('source')(ATOM_SOURCE),
    ],
    source: [first('field')(ATOM_TITLE)],
  };
}

/** A new kept element for `tag` in `role`, with the attributes that the reader looks up, as yet with no elements and no text. */
const elementOf = ({ uri, local, attributes }: SaxesTagNS, role: Role): XmlElement => ({
  uri,
  local,
  role,
  attributes: Object.values(attributes).filter((attribute) =>
    ATTRIBUTES.some((name) => hasName(attribute, name)),
  ),
  children: [],
  counts: new Map(),
  text: [],
});

/**
 * The elements of a document that the reader looks up below a syndication root, kept as
 * the parser meets them, and the errors met on the way. Once an error is met, the answer
 * no longer depends on the elements, and the parse ends with the slice.
 */
class Outline {
  // The kept elements around the parser's position, from the root.
  readonly #open: XmlElement[] = [];
  #lookups: Partial<Record<Role, Lookup[]>> = {};
  #depth = 0;
  // The attributes read so far of the start tag that the parser is in.
  #attributes = 0;
  #errors = 0;
  // The syndication root of the document and the elements kept below it, if it has one.
  feed: KeptFeed | undefined;

  /** The root of a document in a syndication format, whose format says what is kept below it. */
  #root(tag: SaxesTagNS): XmlElement | undefined {
    const format = FORMATS.find(({ root }) => hasName(tag, root));
    if (format === undefined) {
      return undefined;
    }
    const root = elementOf(tag, 'root');
    this.feed = { root, format };
    this.#lookups = lookupsOf(format);
    return root;
  }

  /** An element that the reader looks up in `parent`, unless `parent` keeps it already as often as it may. */
  #child(parent: XmlElement, tag: SaxesTagNS): XmlElement | undefined {
    const lookup = this.#lookups[parent.role]?.find(({ name }) => hasName(tag, name));
    if (lookup === undefined) {
      return undefined;
    }
    const element = elementOf(tag, lookup.role);
    const count = parent.counts.get(lookup) ?? 0;
    if (count >= lookup.most || lookup.accepts?.(element) === false) {
      return undefined;
    }
    parent.counts.set(lookup, count + 1);
    parent.children.push(element);
    return element;
  }

  /** The errors met, each element nested past the depth bound and each attribute past the attribute bound counted as one. */
  get errors(): number {
    return this.#errors;
  }

  fail(): void {
    this.#errors += 1;
  }

  /** Starts the count of the attributes of a start tag, which the parser has just named. */
  startTag(): void {
    this.#attributes = 0;
  }

  /** Counts an attribute of the start tag, as the parser reads it. */
  attribute(): void {
    this.#attributes += 1;
    if (this.#attributes > MAX_FEED_ATTRIBUTES) {
      this.fail();
    }
  }

  /** Keeps a syndication root, or an element that the reader looks up in a kept one. */
  open(tag: SaxesTagNS): void {
    this.#depth += 1;
    if (this.#depth > MAX_FEED_DEPTH) {
      this.fail();
    }
    // An element below one that is not kept is not kept either.
    if (this.#depth !== this.#open.length + 1) {
      return;
    }
    const parent = this.#open.at(-1);
    const element = parent === undefined ? this.#root(tag) : this.#child(parent, tag);
    if (element !== undefined) {
      this.#open.push(element);
    }
  }

  close(): void {
    if (this.#depth === this.#open.length) {
      this.#open.pop();
    }
    this.#depth -= 1;
  }

  /** Gives `chunk` to the kept field around it, if any, which gathers the text of everything it holds. */
  gather(chunk: string): void {
    const element = this.#open.at(-1);
    if (element?.role === 'field') {
      element.text.push(chunk);
    }
  }
}

/**
 * The strict parser, for which a name in a namespace longer than the bound is an error,
 * resolved as if its prefix were not declared: the parser then never spells that
 * namespace out again, not even in the rest of the slice of the error.
 */
class BoundedParser extends SaxesParser<{ xmlns: true }> {
  readonly #onLongNamespace: () => void;

  constructor(onLongNamespace: () => void) {
    super({ xmlns: true });
    this.#onLongNamespace = onLongNamespace;
  }

  override resolve(prefix: string): string | undefined {
    const uri = super.resolve(prefix);
    if (uri !== undefined && uri.length > MAX_NAMESPACE_CHARS) {
      this.#onLongNamespace();
      return undefined;
    }
    return uri;
  }
}

/**
 * The outline of `text` (TRV-17): its syndication root and the elements kept below it,
 * and the number of errors that the parser met, each name in a namespace longer than the
 * bound counted as one. The parser takes `text` a slice at a time and stops after the
 * slice of the first error, which settles the answer, so that a document full of errors,
 * one nested past the depth bound, whose cost would grow with the square of its depth,
 * or one whose start tag holds more attributes than their bound, each of which could cost
 * an error at the tag's end, costs a slice or two.
 */
export function outlineOf(text: string): DocumentOutline {
  const outline = new Outline();
  const parser = new BoundedParser(() => {
    outline.fail();
  });
  const gather = (chunk: string): void => {
    outline.gather(chunk);
  };
  parser.on('error', () => {
    outline.fail();
  });
  parser.on('opentagstart', () => {
    outline.startTag();
  });
  parser.on('attribute', () => {
    outline.attribute();
  });
  parser.on('opentag', (tag: SaxesTagNS) => {
    outline.open(tag);
  });
  parser.on('closetag', () => {
    outline.close();
  });
  parser.on('text', gather);
  parser.on('cdata', gather);
  for (let start = 0; start < text.length && outline.errors === 0; start += PARSE_SLICE_CHARS) {
    parser.write(text.slice(start, start + PARSE_SLICE_CHARS));
  }
  parser.close();
  return { feed: outline.feed, errors: outline.errors };
}
