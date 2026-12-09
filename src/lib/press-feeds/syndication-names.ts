// The names of the syndication formats that the press feeds read, RSS 2.0, RSS 1.0 and
// Atom (TRV-17): the root, the channel and the items of each, and the elements and
// attributes that carry each field of an item. syndication-outline.ts keeps the elements
// of these names, and syndication-xml.ts reads them.

/** A name in its namespace: the namespace's URI, empty for none, and the local name. */
export type Name = readonly [uri: string, local: string];

const ATOM = 'http://www.w3.org/2005/Atom';
/** The namespace of RSS 1.0, which a broken document that may be such a feed holds (COL-41). */
export const RSS_1 = 'http://purl.org/rss/1.0/';
const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const DC = 'http://purl.org/dc/elements/1.1/';
// eslint-disable-next-line unicorn/prefer-https -- a namespace is a name that XML compares as written, not an address to request
const CONTENT = 'http://purl.org/rss/1.0/modules/content/';
const XML = 'http://www.w3.org/XML/1998/namespace';

// Where each field of an item is, by the names that carry it, the earlier ones first.
export const IDENTIFIER: readonly Name[] = [
  ['', 'guid'],
  [ATOM, 'id'],
];
export const LINK: readonly Name[] = [
  ['', 'link'],
  [RSS_1, 'link'],
];
export const TITLE: readonly Name[] = [
  ['', 'title'],
  [RSS_1, 'title'],
  [ATOM, 'title'],
];
export const PUBLISHED: readonly Name[] = [
  ['', 'pubDate'],
  [ATOM, 'published'],
  [DC, 'date'],
];
export const UPDATED: readonly Name[] = [[ATOM, 'updated']];
export const LANGUAGE: readonly Name[] = [
  ['', 'language'],
  [DC, 'language'],
];
// RSS's source names the outlet; Atom's names its feed, whose title is the outlet (COL-06).
export const RSS_SOURCE: readonly Name[] = [['', 'source']];
// The summary, else the content of an item that gives no summary (COL-27).
export const EXCERPT: readonly Name[] = [
  ['', 'description'],
  [RSS_1, 'description'],
  [ATOM, 'summary'],
  [CONTENT, 'encoded'],
  [ATOM, 'content'],
];
export const FIELDS: readonly (readonly Name[])[] = [
  IDENTIFIER,
  LINK,
  TITLE,
  PUBLISHED,
  UPDATED,
  LANGUAGE,
  RSS_SOURCE,
  EXCERPT,
];
export const ATOM_SOURCE: Name = [ATOM, 'source'];
export const ATOM_TITLE: Name = [ATOM, 'title'];
export const ATOM_LINK: Name = [ATOM, 'link'];
export const XML_LANG: Name = [XML, 'lang'];
export const XML_BASE: Name = [XML, 'base'];
export const RDF_ABOUT: Name = [RDF, 'about'];
export const HREF: Name = ['', 'href'];
export const REL: Name = ['', 'rel'];
// The attributes that the reader looks up, the only ones that an element keeps.
export const ATTRIBUTES: readonly Name[] = [XML_LANG, XML_BASE, RDF_ABOUT, HREF, REL];

/** A syndication format: its root element, its channel (none in Atom) and its items. */
export type Format = Readonly<{
  root: Name;
  channel: Name | null;
  item: Name;
  itemsInChannel: boolean;
}>;

export const FORMATS: readonly Format[] = [
  { root: ['', 'rss'], channel: ['', 'channel'], item: ['', 'item'], itemsInChannel: true },
  { root: [RDF, 'RDF'], channel: [RSS_1, 'channel'], item: [RSS_1, 'item'], itemsInChannel: false },
  { root: [ATOM, 'feed'], channel: null, item: [ATOM, 'entry'], itemsInChannel: false },
];

/** Whether `named`, an element or an attribute, carries `name`: the same namespace and the same local name (TRV-17). */
export function hasName(
  named: Readonly<{ uri: string; local: string }>,
  [uri, local]: Name,
): boolean {
  return named.uri === uri && named.local === local;
}
