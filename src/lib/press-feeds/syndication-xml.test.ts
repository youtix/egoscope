import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { parseTimestamp } from '@/lib/time';

import { MAX_FEED_ITEMS } from './syndication-outline';
import { feedIn, MAX_ADDRESS_CHARS, webAddress } from './syndication-xml';

import type { PressFeedsErrorKind } from './errors';
import type { FeedDocument } from './syndication-xml';
import type { FeedItem } from './types';
import type { ParsedTimestamp } from '@/lib/time';

const FIXTURES = path.join(import.meta.dirname, '../../../data/fixtures/press-feeds');
const COURTSIDE = 'https://courtside.example.test/feed.xml';
const BASELINE = 'https://baseline.example.test/atom.xml';
const XML_TYPE = 'application/xml';

const fixture = (name: string): Uint8Array => readFileSync(path.join(FIXTURES, name));
const bytesOf = (text: string): Uint8Array => new TextEncoder().encode(text);

/** A date as the time module reads the text a feed wrote. */
function at(text: string): ParsedTimestamp {
  const parsed = parseTimestamp(text);
  if (!parsed.ok) {
    throw new RangeError(`Not a date: ${text}`);
  }
  return parsed.timestamp;
}

const EMPTY_ITEM: FeedItem = {
  identifier: null,
  link: null,
  title: null,
  publishedAt: null,
  updatedAt: null,
  language: null,
  originOutlet: null,
  excerpt: null,
};

/** An item that gives `fields` and lacks every other. */
const item = (fields: Partial<FeedItem>): FeedItem => ({ ...EMPTY_ITEM, ...fields });

/** An RSS 2.0 document whose channel holds `items`. */
const rss = (items: string, before = ''): string =>
  `${before}<rss version="2.0"><channel><title>Invented</title>${items}</channel></rss>`;

/** An RSS 2.0 document after `declaration`, in ISO-8859-1, whose one item has a title with an accent. */
const latin = (declaration: string): Uint8Array =>
  Buffer.from(`${declaration}${rss('<item><title>Crónica</title></item>')}`, 'latin1');

/** The title of the first item that `bytes` give, or the error of a body that gives none. */
function titleOf(bytes: Uint8Array, contentType: string | null): unknown {
  const document = feedIn(bytes, contentType, COURTSIDE);
  return document.ok ? document.feed.items[0]?.title : document.error;
}

/** What a body gives: `read` for a feed, else the kind of its failure. */
type Kind = 'read' | PressFeedsErrorKind;
const kindOf = (document: FeedDocument): Kind => (document.ok ? 'read' : document.error.kind);

// What comes before a document's root, and the content type of its answer. The byte order
// mark of UTF-8 is read as three characters under the ISO-8859-1 that the answer names, the
// one byte of an é in ISO-8859-1 is no text in the UTF-8 that the answer names, and a
// no-break space is no XML whitespace.
const BEFORE = {
  nothing: { text: '', type: XML_TYPE },
  textWarning: {
    text: 'Warning: Undefined variable $title in /srv/feed.php on line 12\n',
    type: XML_TYPE,
  },
  htmlWarning: {
    text: '<br />\n<b>Warning</b>:  Undefined variable $title in <b>/srv/feed.php</b> on line <b>12</b><br />\n',
    type: XML_TYPE,
  },
  unclosedHtml: { text: '<html><body><p>A cached copy<br>\n', type: XML_TYPE },
  comment: { text: '<!-- cached -->\n', type: XML_TYPE },
  byteOrderMark: { text: 'ï»¿', type: 'application/rss+xml; charset=ISO-8859-1' },
  brokenMarkup: { text: 'Unclosed <b>markup</p>\n'.repeat(400), type: XML_TYPE },
  strayByte: { text: 'é', type: 'application/xml; charset=utf-8' },
  noBreakSpace: { text: '\u{A0}', type: 'application/rss+xml; charset=ISO-8859-1' },
} as const;
const DECLARATION = '<?xml version="1.0" encoding="UTF-8"?>\n';
// The documents, in ASCII alone, so that their bytes are the same in UTF-8 and in ISO-8859-1.
const DOCUMENTS = {
  rss2: `${DECLARATION}<rss version="2.0"><channel><title>Courtside</title><item><guid>c-1</guid><title>Teodor Vrask is back</title></item><item><guid>c-2</guid></item></channel></rss>\n`,
  atom: `${DECLARATION}<feed xmlns="http://www.w3.org/2005/Atom"><title>Baseline</title><entry><id>b-1</id><title>Ilan Corvato stays</title></entry><entry><id>b-2</id></entry></feed>\n`,
  rss1: `${DECLARATION}<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns="http://purl.org/rss/1.0/"><channel><title>Quiet</title></channel><item rdf:about="https://quiet.example.test/a1"><title>Calme plat</title></item><item rdf:about="https://quiet.example.test/a2"/></rdf:RDF>\n`,
  htmlPage: `<!DOCTYPE html>\n<html lang="en"><head><meta charset="utf-8"><title>Courtside</title><link rel="alternate" type="application/rss+xml" href="/feed.xml"></head><body><p>The front page.</p></body></html>\n`,
  // A page whose script writes a feed's start tag, which a broken body holds as text.
  quotingPage: `<!DOCTYPE html>\n<html><head><meta charset="utf-8"><script>const head = '<rss version="2.0">';</script></head><body><p>A page about feeds, and longer than its script.</p></body></html>\n`,
  otherXml: `${DECLARATION}<scores><game home="Harbor City" away="Mesa Verde"/><game home="Pine Hollow" away="Red Rock"/></scores>\n`,
  json: '{"items":[{"title":"Teodor Vrask is back"},{"title":"Mika Lindqvar signs"}]}\n',
  plainText: 'The feed has moved: the news is on the front page of Courtside.\n',
} as const;
// The damage done to a document: none, cut in the middle, or a server's warning after it.
const DAMAGES: readonly ((document: string) => string)[] = [
  (document) => document,
  (document) => document.slice(0, Math.floor(document.length / 2)),
  (document) => `${document}<br />\n<b>Warning</b>:  Cannot modify header information<br />\n`,
];

/** The kinds that a document gives after `before`, for each damage. */
const kindsAfter = (
  { text, type }: (typeof BEFORE)[keyof typeof BEFORE],
  document: string,
): Kind[] =>
  DAMAGES.map((damage) => {
    const body = Buffer.from(`${text}${damage(document)}`, 'latin1');
    return kindOf(feedIn(body, type, COURTSIDE));
  });

const READ_ONLY_INTACT = ['read', 'unreadable', 'unreadable'];
const UNREADABLE_ALL = ['unreadable', 'unreadable', 'unreadable'];
const NOT_A_FEED_ALL = ['not_a_feed', 'not_a_feed', 'not_a_feed'];
// What each body gives, by the rule of feedIn, worked out by hand: by what comes before the
// root, then by what the document is, for each damage (none, cut, an error after the root).
const BROKEN_BEFORE = {
  rss2: UNREADABLE_ALL,
  atom: UNREADABLE_ALL,
  rss1: UNREADABLE_ALL,
  htmlPage: NOT_A_FEED_ALL,
  quotingPage: UNREADABLE_ALL,
  otherXml: NOT_A_FEED_ALL,
  json: NOT_A_FEED_ALL,
  plainText: NOT_A_FEED_ALL,
};
const EXPECTED_KINDS = {
  nothing: {
    rss2: READ_ONLY_INTACT,
    atom: READ_ONLY_INTACT,
    rss1: READ_ONLY_INTACT,
    htmlPage: NOT_A_FEED_ALL,
    quotingPage: UNREADABLE_ALL,
    otherXml: NOT_A_FEED_ALL,
    json: NOT_A_FEED_ALL,
    plainText: NOT_A_FEED_ALL,
  },
  textWarning: BROKEN_BEFORE,
  htmlWarning: BROKEN_BEFORE,
  unclosedHtml: BROKEN_BEFORE,
  comment: BROKEN_BEFORE,
  byteOrderMark: BROKEN_BEFORE,
  brokenMarkup: BROKEN_BEFORE,
  strayByte: BROKEN_BEFORE,
  noBreakSpace: BROKEN_BEFORE,
};

describe('feedIn', () => {
  it('[TRV-17] [COL-06] [COL-17] [COL-19] [COL-20] [COL-27] [CL-COL-01] reads an RSS 2.0 feed into its items as the feed gives them', () => {
    expect(feedIn(fixture('courtside-rss.xml'), 'application/rss+xml', COURTSIDE)).toStrictEqual({
      ok: true,
      feed: {
        language: 'en-us',
        items: [
          item({
            identifier: 'courtside-1042',
            link: 'https://courtside.example.test/2026/11/20/vrask-ankle',
            title: 'Teodor Vrask leaves practice with a sprained ankle',
            publishedAt: at('Fri, 20 Nov 2026 18:30:00 -0500'),
            excerpt: '<p>The forward <b>limped off</b> during the morning session.</p>',
          }),
          item({
            identifier: 'courtside-1041',
            link: 'https://courtside.example.test/2026/11/20/lindqvar-return',
            title: 'Mika Lindqvar is cleared to return',
            publishedAt: at('2026-11-20'),
            excerpt: '<p>Back on the floor before the road trip & ready.</p>',
          }),
          item({
            identifier: 'courtside-1040',
            link: 'https://courtside.example.test/2026/11/20/brannoch-trade',
            title: 'Ozzie Brannoch asks for a trade',
            publishedAt: at('Fri, 20 Nov 2026 09:15:00'),
            excerpt: "<p>The guard's agent met the front office.</p>",
          }),
          item({
            identifier: 'courtside-1039',
            link: 'https://courtside.example.test/2026/11/19/injury-report',
            title: 'The injury report, updated',
            updatedAt: at('2026-11-19T22:00:00Z'),
          }),
          item({
            identifier: 'courtside-1038',
            title: 'A headline without a link',
            publishedAt: at('Thu, 19 Nov 2026 20:00:00 GMT'),
          }),
          item({
            identifier: 'courtside-1037',
            link: 'https://courtside.example.test/2026/11/19/untitled',
            publishedAt: at('Thu, 19 Nov 2026 19:00:00 +0000'),
          }),
          item({
            identifier: 'courtside-1036',
            link: 'https://courtside.example.test/2026/11/19/cronica',
            title: 'Crónica del partido de anoche',
            publishedAt: at('Thu, 19 Nov 2026 12:00:00 +0000'),
            language: 'es',
          }),
          item({
            identifier: 'courtside-1035',
            link: 'https://dunkdigest.example.test/2026/11/20/corvato-extension',
            title: 'Ilan Corvato extends his contract',
            publishedAt: at('Fri, 20 Nov 2026 08:00:00 +0100'),
            originOutlet: 'Dunk Digest',
          }),
          item({ excerpt: 'An item with neither a title, a link, an identifier nor a date.' }),
        ],
      },
    });
  });

  it('[TRV-17] [COL-06] [COL-17] [COL-19] [COL-27] [CL-COL-01] reads an Atom feed, its links against its bases and its web addresses only', () => {
    expect(feedIn(fixture('baseline-atom.xml'), null, BASELINE)).toStrictEqual({
      ok: true,
      feed: {
        language: 'fr',
        items: [
          item({
            identifier: 'tag:baseline.example.test,2026:entry-311',
            link: 'https://baseline.example.test/articles/corvato-prolonge',
            title: 'Ilan Corvato prolonge <em>trois ans</em>',
            publishedAt: at('2026-11-21T07:45:00+01:00'),
            updatedAt: at('2026-11-21T09:10:00+01:00'),
            excerpt: '<p>Le pivot reste au club.</p>',
          }),
          item({
            identifier: 'tag:baseline.example.test,2026:entry-310',
            link: 'https://baseline.example.test/english/brannoch-talks',
            title: 'Ozzie Brannoch trade talks stall',
            updatedAt: at('2026-11-20T23:30:00Z'),
            language: 'en',
            excerpt: 'Talks stalled overnight.',
          }),
          item({
            identifier: 'tag:baseline.example.test,2026:entry-309',
            link: 'https://courtside.example.test/2026/11/20/lindqvar-return',
            title: "Mika Lindqvar reprend l'entraînement",
            publishedAt: at('2026-11-20T18:00:00Z'),
            updatedAt: at('2026-11-20T18:00:00Z'),
            originOutlet: 'Courtside Daily',
            excerpt: "Le meneur a repris l'entraînement.",
          }),
          item({
            identifier: 'tag:baseline.example.test,2026:entry-308',
            updatedAt: at('2026-11-19T10:00:00Z'),
          }),
        ],
      },
    });
  });

  it('[TRV-17] [COL-17] [CL-COL-01] reads an RSS 1.0 feed, an RSS feed without a channel and an Atom feed whose elements carry a prefix and whose root gives its language', () => {
    const rdf = `<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"
        xmlns="http://purl.org/rss/1.0/" xmlns:dc="http://purl.org/dc/elements/1.1/">
      <channel rdf:about="https://quiet.example.test/"><title>Quiet</title><dc:language>fr</dc:language></channel>
      <item rdf:about=" https://quiet.example.test/a1 "><title>Calme plat</title>
        <link>https://quiet.example.test/a1</link><dc:date>2026-11-20T10:00:00+01:00</dc:date>
        <description>Rien de neuf.</description></item>
    </rdf:RDF>`;
    const prefixed = `<atom:feed xmlns:atom="http://www.w3.org/2005/Atom" xmlns:dc="http://purl.org/dc/elements/1.1/">
      <dc:language>de</dc:language><atom:entry><atom:id>p-1</atom:id><atom:title>Prefixed</atom:title>
        <atom:link href="https://prefixed.example.test/p-1"/></atom:entry>
    </atom:feed>`;

    expect(feedIn(bytesOf(rdf), XML_TYPE, 'https://quiet.example.test/rss')).toStrictEqual({
      ok: true,
      feed: {
        language: 'fr',
        items: [
          item({
            identifier: 'https://quiet.example.test/a1',
            link: 'https://quiet.example.test/a1',
            title: 'Calme plat',
            publishedAt: at('2026-11-20T10:00:00+01:00'),
            excerpt: 'Rien de neuf.',
          }),
        ],
      },
    });
    expect(feedIn(bytesOf('<rss version="2.0"/>'), XML_TYPE, COURTSIDE)).toStrictEqual({
      ok: true,
      feed: { language: null, items: [] },
    });
    expect(feedIn(bytesOf(prefixed), XML_TYPE, BASELINE)).toStrictEqual({
      ok: true,
      feed: {
        language: 'de',
        items: [
          item({ identifier: 'p-1', link: 'https://prefixed.example.test/p-1', title: 'Prefixed' }),
        ],
      },
    });
  });

  it('[TRV-17] reads the first items of a feed, up to the bound, in the feed order', () => {
    const items = Array.from(
      { length: MAX_FEED_ITEMS + 1 },
      (_, index) => `<item><guid>item-${String(index)}</guid></item>`,
    ).join('');
    // The channel's other elements, after its items, are still read.
    const document = feedIn(bytesOf(rss(`${items}<language>fr</language>`)), XML_TYPE, COURTSIDE);
    const identifiers = document.ok ? document.feed.items.map(({ identifier }) => identifier) : [];

    expect(MAX_FEED_ITEMS).toBe(500);
    expect(identifiers).toHaveLength(MAX_FEED_ITEMS);
    expect([identifiers.at(0), identifiers.at(-1)]).toStrictEqual(['item-0', 'item-499']);
    expect(document.ok && document.feed.language).toBe('fr');
  });

  it('[TRV-17] [COL-41] answers a document whose root is no feed, or that has none, as not a feed', () => {
    const notFeeds = [
      fixture('front-page.html'),
      bytesOf('<?xml version="1.0"?><html><body><p>A page</p></body></html>'),
      bytesOf('{"items":[]}'),
      bytesOf(''),
      bytesOf('<feed><entry/></feed>'),
    ];

    expect(notFeeds.map((bytes) => feedIn(bytes, 'text/html', COURTSIDE))).toStrictEqual(
      notFeeds.map(() => ({ ok: false, error: { kind: 'not_a_feed' } })),
    );
  });

  it('[TRV-17] [COL-41] answers a feed that is not well-formed as unreadable', () => {
    const broken = [
      rss('<item><title>Cut off</title>').slice(0, -'</channel></rss>'.length),
      rss('<item><title>An&nbsp;entity that XML does not define</title></item>'),
      rss('<item><dc:date>2026-11-20</dc:date></item>'),
    ];

    expect(broken.map((text) => feedIn(bytesOf(text), XML_TYPE, COURTSIDE))).toStrictEqual(
      broken.map(() => ({ ok: false, error: { kind: 'unreadable' } })),
    );
  });

  it('[TRV-17] refuses an entity bomb as unreadable without expanding it', () => {
    const levels = Array.from({ length: 9 }, (_, level) => {
      const inner = level === 0 ? 'lol' : `&lol${String(level - 1)};`.repeat(10);
      return `<!ENTITY lol${String(level)} "${inner}">`;
    });
    const bomb = rss('<item><title>&lol8;</title></item>', `<!DOCTYPE rss [${levels.join('')}]>`);

    expect(feedIn(bytesOf(bomb), XML_TYPE, COURTSIDE)).toStrictEqual({
      ok: false,
      error: { kind: 'unreadable' },
    });
  });

  it('[COL-41] answers a broken body as unreadable when it holds the start tag of a feed, else as not a feed, whatever comes before the root', () => {
    const kinds = Object.entries(BEFORE).map(([name, before]) => [
      name,
      Object.fromEntries(
        Object.entries(DOCUMENTS).map(([documentName, document]) => [
          documentName,
          kindsAfter(before, document),
        ]),
      ),
    ]);

    expect(BEFORE.brokenMarkup.text.length).toBeGreaterThan(8192);
    expect(Object.fromEntries(kinds)).toStrictEqual(EXPECTED_KINDS);
  });

  it('[COL-41] tells the start tag of a feed in a broken body from a longer name, an escaped tag and a prefixed rss', () => {
    const tags = ['<rss>', '<rss/>', '<rss\tversion="2.0">', '<rss\r\n', '<feed\nxmlns="urn:x">'];
    const prefixed = ['<atom:feed xmlns:atom="urn:x">', '<RDF>', '<rdf:RDF/>', '<r-1.x:RDF>'];
    const others = ['<rssx>', '<feeds/>', '<rdf:RDFa>', '<x:rss>', '&lt;rss version="2.0"&gt;'];
    const more = ['< rss>', '<RSS>', '<:feed>', '<1x:feed>', '<rss'];
    const kinds = [...tags, ...prefixed, ...others, ...more].map((tag) => {
      const body = bytesOf(`Warning: a broken body\n${tag}`);
      return kindOf(feedIn(body, XML_TYPE, COURTSIDE));
    });

    expect(kinds).toStrictEqual([
      ...[...tags, ...prefixed].map(() => 'unreadable'),
      ...[...others, ...more].map(() => 'not_a_feed'),
    ]);
  });

  it('[COL-17] [TRV-17] decodes a feed in the charset its answer names, else its declaration', () => {
    expect(titleOf(latin(''), 'application/rss+xml; charset="ISO-8859-1"')).toBe('Crónica');
    // A declaration after a comment names no encoding: the body is no text in UTF-8, and
    // holds the start tag of a feed.
    expect(
      [
        ' <?xml version="1.0" encoding="iso-8859-1"?>',
        "<?xml version='1.0' encoding='latin1'?>",
        '<!-- note --><?xml version="1.0" encoding="UTF-16"?>',
      ].map((declaration) => titleOf(latin(declaration), null)),
    ).toStrictEqual(['Crónica', 'Crónica', { kind: 'unreadable' }]);
    // The answer's charset, named in any case, with spaces and a parameter after it, comes first.
    const named = 'application/rss+xml; Charset = ISO-8859-1; profile=news';
    expect(titleOf(latin('<?xml version="1.0" encoding="UTF-8"?>'), named)).toBe('Crónica');
    expect(titleOf(latin(''), null)).toStrictEqual({ kind: 'unreadable' });
    expect(titleOf(latin(''), 'text/xml; charset=no-such-charset')).toStrictEqual({
      kind: 'unreadable',
    });
  });

  it('[COL-41] [TRV-17] answers a body that is no text in its charset by the start tag of a feed in its text', () => {
    const page =
      '<!DOCTYPE html>\n<html lang="fr"><head><meta charset="windows-1252"><title>Le Courtside</title></head><body><p>Défaite à domicile, la première de la saison.</p></body></html>\n';
    const inWindows1252 = Buffer.from(page, 'latin1');
    const strayByte = Uint8Array.from([...bytesOf(page), 0xe9]);
    const image = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0xd8]);
    // A body cut inside the name of the encoding that its declaration gives, from `U` to `UTF-`.
    const labelAt = DECLARATION.indexOf('encoding="') + 'encoding="'.length;
    const cutInLabel = ['U', 'UT', 'UTF', 'UTF-'].map((label) =>
      bytesOf(DOCUMENTS.rss2.slice(0, labelAt + label.length)),
    );
    const bodies: readonly (readonly [Uint8Array, string])[] = [
      [inWindows1252, 'text/html'],
      [inWindows1252, 'text/html; charset=windows-1252'],
      [strayByte, 'text/html; charset=utf-8'],
      [image, 'image/png'],
      [bytesOf(page), 'text/html; charset=no-such-charset'],
      ...cutInLabel.map((bytes) => [bytes, XML_TYPE] as const),
      [latin(''), 'application/rss+xml; charset=utf-8'],
      [latin(''), 'text/xml; charset=no-such-charset'],
      // A feed in UTF-16 cut in the middle of a character, read leniently in UTF-16.
      [
        Uint8Array.from([...Buffer.from(DOCUMENTS.rss2, 'utf16le'), 0x3c]),
        'text/xml; charset=utf-16le',
      ],
    ];

    expect(cutInLabel.map((bytes) => Buffer.from(bytes).toString('latin1'))).toStrictEqual([
      '<?xml version="1.0" encoding="U',
      '<?xml version="1.0" encoding="UT',
      '<?xml version="1.0" encoding="UTF',
      '<?xml version="1.0" encoding="UTF-',
    ]);
    expect(bodies.map(([bytes, type]) => kindOf(feedIn(bytes, type, COURTSIDE)))).toStrictEqual([
      ...Array.from({ length: 5 + cutInLabel.length }, () => 'not_a_feed'),
      'unreadable',
      'unreadable',
      'unreadable',
    ]);
  });

  it('[TRV-17] [COL-26] resolves the link of an item against the bases of its root, its channel, itself and its alternate link, in this order', () => {
    const document = [
      '<rss version="2.0" xml:base="https://mirror.example.test/a/">',
      '<channel xml:base="b/"><item xml:base="c/"><link>d</link></item>',
      '<item><atom:link xmlns:atom="http://www.w3.org/2005/Atom" xml:base="e/" href="f"/></item>',
      '</channel></rss>',
    ].join('');

    expect(feedIn(bytesOf(document), XML_TYPE, COURTSIDE)).toStrictEqual({
      ok: true,
      feed: {
        language: null,
        items: [
          item({ link: 'https://mirror.example.test/a/b/c/d' }),
          item({ link: 'https://mirror.example.test/a/b/e/f' }),
        ],
      },
    });
  });

  it('[TRV-17] [COL-26] reads an address as long as the bound, and ignores a longer base or link', () => {
    const mirror = 'https://mirror.example.test/';
    const folder = (length: number): string =>
      `${mirror}${'a'.repeat(length - mirror.length - 1)}/`;
    const [atBound, longer] = [folder(MAX_ADDRESS_CHARS), folder(MAX_ADDRESS_CHARS + 1)];
    const items = [
      `<item xml:base="${atBound}"><link>./</link></item>`,
      `<item xml:base="${longer}"><link>./</link></item>`,
      `<item><link>${longer}</link></item>`,
    ].join('');
    const expected = [atBound, 'https://courtside.example.test/', null].map((link) =>
      item({ link }),
    );
    const body = bytesOf(rss(items));

    expect(MAX_ADDRESS_CHARS).toBe(8000);
    expect(feedIn(body, XML_TYPE, COURTSIDE)).toStrictEqual({
      ok: true,
      feed: { language: null, items: expected },
    });
  });

  it('[COL-17] gives the language of a feed and of an item by a language element, else by xml:lang, the channel before the root', () => {
    const document =
      '<rss version="2.0" xml:lang="en"><channel xml:lang=" de "><item xml:lang="it"><language>fr</language></item><item xml:lang=" es "/></channel></rss>';

    expect(feedIn(bytesOf(document), XML_TYPE, COURTSIDE)).toStrictEqual({
      ok: true,
      feed: { language: 'de', items: [item({ language: 'fr' }), item({ language: 'es' })] },
    });
  });

  it('[TRV-17] [COL-06] [COL-17] [COL-19] [COL-27] gives each field of an item by the first of its names, whatever their order in the item', () => {
    const namespaces = [
      'xmlns:atom="http://www.w3.org/2005/Atom"',
      'xmlns:dc="http://purl.org/dc/elements/1.1/"',
      'xmlns:content="http://purl.org/rss/1.0/modules/content/"',
    ].join(' ');
    const reversed = [
      '<atom:id>later-id</atom:id><guid>first-id</guid>',
      '<atom:link href="https://courtside.example.test/alternate"/>',
      '<link>https://courtside.example.test/main</link>',
      '<atom:title>Later title</atom:title><title>First title</title>',
      '<dc:date>2026-11-03</dc:date><atom:published>2026-11-02T08:00:00Z</atom:published>',
      '<pubDate>Sun, 01 Nov 2026 08:00:00 GMT</pubDate>',
      '<dc:language>en</dc:language><language>fr</language>',
      '<atom:source><atom:title>Later outlet</atom:title></atom:source>',
      '<source url="https://wire.example.test/rss">First outlet</source>',
      '<content:encoded>Later excerpt</content:encoded><description>First excerpt</description>',
    ].join('');
    const middle = [
      '<dc:date>2026-11-03</dc:date><atom:published>2026-11-02T08:00:00Z</atom:published>',
      '<atom:content>Content</atom:content><content:encoded>Encoded</content:encoded>',
      '<atom:summary>Summary</atom:summary>',
    ].join('');
    const items = `<item ${namespaces}>${reversed}</item><item ${namespaces}>${middle}</item>`;
    const entry =
      '<feed xmlns="http://www.w3.org/2005/Atom"><entry><content>Content</content><summary>Summary</summary></entry></feed>';

    const body = bytesOf(rss(items));

    expect(feedIn(body, XML_TYPE, COURTSIDE)).toStrictEqual({
      ok: true,
      feed: {
        language: null,
        items: [
          {
            identifier: 'first-id',
            link: 'https://courtside.example.test/main',
            title: 'First title',
            publishedAt: at('Sun, 01 Nov 2026 08:00:00 GMT'),
            updatedAt: null,
            language: 'fr',
            originOutlet: 'First outlet',
            excerpt: 'First excerpt',
          },
          item({ publishedAt: at('2026-11-02T08:00:00Z'), excerpt: 'Summary' }),
        ],
      },
    });
    expect(feedIn(bytesOf(entry), XML_TYPE, BASELINE)).toStrictEqual({
      ok: true,
      feed: { language: null, items: [item({ excerpt: 'Summary' })] },
    });
  });
});

describe('webAddress', () => {
  it('[COL-26] gives web addresses only, made absolute against their base', () => {
    expect(webAddress(' /a/b ', 'https://x.example.test/feed')).toBe('https://x.example.test/a/b');
    // The address parser trims ASCII spaces alone, and would keep no-break spaces in the path.
    expect(webAddress('\u{A0}/a/b\u{A0}', 'https://x.example.test/feed')).toBe(
      'https://x.example.test/a/b',
    );
    expect(webAddress('http://x.example.test/a')).toBe('http://x.example.test/a');
    expect(
      ['file:///etc/hosts', 'mailto:desk@x.example.test', 'no address', null].map((text) =>
        webAddress(text),
      ),
    ).toStrictEqual([null, null, null, null]);
  });
});
