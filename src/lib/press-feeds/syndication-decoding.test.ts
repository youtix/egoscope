import { describe, expect, it } from 'vitest';

import { decoded } from './syndication-decoding';
import { feedIn } from './syndication-xml';

import type { FeedDocument } from './syndication-xml';

const COURTSIDE = 'https://courtside.example.test/feed.xml';
const XML_TYPE = 'application/xml';
const DECLARATION = '<?xml version="1.0" encoding="UTF-8"?>\n';
const LATIN_1_TYPE = 'application/rss+xml; charset=ISO-8859-1';
const UTF_8_MARK = [0xef, 0xbb, 0xbf];
const UTF_16BE_MARK = [0xfe, 0xff];
const UTF_16LE_MARK = [0xff, 0xfe];

/** An RSS 2.0 document after `declaration`, whose one item has a title with an accent. */
const rss = (declaration = ''): string =>
  `${declaration}<rss version="2.0"><channel><title>Invented</title><item><title>Crónica</title></item></channel></rss>`;

/** The document after `declaration` in ISO-8859-1. */
const latin = (declaration: string): Uint8Array => Buffer.from(rss(declaration), 'latin1');

/** The bytes of `mark`, then those of `text` in `encoding`. */
const marked = (mark: readonly number[], text: string, encoding: BufferEncoding): Uint8Array =>
  Uint8Array.from([...mark, ...Buffer.from(text, encoding)]);

/** The document in UTF-16BE: Node writes UTF-16 in little-endian order alone. */
const utf16be = (text: string): Uint8Array => Buffer.from(text, 'utf16le').swap16();

const bytesOf = (text: string): Uint8Array => new TextEncoder().encode(text);

/** What a body gives: `read` for a feed, else the kind of its failure. */
const kindOf = (document: FeedDocument): string => (document.ok ? 'read' : document.error.kind);

/** The title of the first item that `bytes` give, or the error of a body that gives none. */
function titleOf(bytes: Uint8Array, contentType: string | null): unknown {
  const document = feedIn(bytes, contentType, COURTSIDE);
  return document.ok ? document.feed.items[0]?.title : document.error;
}

describe('decoded', () => {
  it('[COL-41] [TRV-17] answers a body that is no text in its charset by the start tag of a feed in its text', () => {
    const page =
      '<!DOCTYPE html>\n<html lang="fr"><head><meta charset="windows-1252"><title>Le Courtside</title></head><body><p>Défaite à domicile, la première de la saison.</p></body></html>\n';
    const inWindows1252 = Buffer.from(page, 'latin1');
    const strayByte = Uint8Array.from([...bytesOf(page), 0xe9]);
    const image = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0xd8]);
    // A body cut inside the name of the encoding that its declaration gives, from `U` to `UTF-`.
    const labelAt = DECLARATION.indexOf('encoding="') + 'encoding="'.length;
    const cutInLabel = ['U', 'UT', 'UTF', 'UTF-'].map((label) =>
      bytesOf(rss(DECLARATION).slice(0, labelAt + label.length)),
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
        Uint8Array.from([...Buffer.from(rss(DECLARATION), 'utf16le'), 0x3c]),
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

  it('[TRV-17] finds the encoding of a declaration after a tab or a carriage return and a line feed, and reads the feed after them', () => {
    const declaration = '<?xml version="1.0" encoding="ISO-8859-1"?>';

    expect(
      ['\t', '\r\n'].map((space) => titleOf(latin(`${space}${declaration}`), null)),
    ).toStrictEqual(['Crónica', 'Crónica']);
  });

  it('[TRV-17] [COL-41] reads a body in the encoding that its byte order mark names, before the charset of its answer and its declaration', () => {
    const utf8Declaration = '<?xml version="1.0" encoding="UTF-8"?>';
    const utf16Declaration = '<?xml version="1.0" encoding="UTF-16"?>';
    const bodies: readonly (readonly [Uint8Array, string | null])[] = [
      [marked(UTF_16LE_MARK, rss(), 'utf16le'), null],
      [marked(UTF_16LE_MARK, rss(utf16Declaration), 'utf16le'), null],
      [Uint8Array.from([...UTF_16BE_MARK, ...utf16be(rss())]), 'text/xml; charset=utf-16'],
      [marked(UTF_8_MARK, rss(), 'utf8'), LATIN_1_TYPE],
      [marked(UTF_16LE_MARK, rss(utf8Declaration), 'utf16le'), null],
    ];

    expect(bodies.map(([bytes, type]) => titleOf(bytes, type))).toStrictEqual(
      bodies.map(() => 'Crónica'),
    );
  });

  it('[TRV-17] drops the byte order mark from the text, and takes no other bytes for one', () => {
    const latinText = (text: string): Uint8Array => Buffer.from(text, 'latin1');

    expect([
      decoded(marked(UTF_8_MARK, 'a', 'utf8'), LATIN_1_TYPE),
      decoded(Uint8Array.from([...UTF_16BE_MARK, 0, 0x61]), 'text/xml'),
      decoded(marked(UTF_16LE_MARK, 'a', 'utf16le'), 'text/xml; charset=utf-8'),
      // The first bytes of a mark, alone, name nothing: the charset of the answer reads them.
      decoded(latinText('ïx'), LATIN_1_TYPE),
      decoded(latinText('ï»x'), LATIN_1_TYPE),
      decoded(latinText('þx'), LATIN_1_TYPE),
      decoded(latinText('ÿx'), LATIN_1_TYPE),
    ]).toStrictEqual([
      { text: 'a', isText: true },
      { text: 'a', isText: true },
      { text: 'a', isText: true },
      { text: 'ïx', isText: true },
      { text: 'ï»x', isText: true },
      { text: 'þx', isText: true },
      { text: 'ÿx', isText: true },
    ]);
  });

  it('[TRV-17] [COL-41] leaves a body in UTF-16 without a mark and without a charset unread, as XML 1.0 requires the mark of UTF-16', () => {
    const unmarked = Buffer.from(rss(), 'utf16le');

    expect(titleOf(unmarked, null)).toStrictEqual({ kind: 'not_a_feed' });
  });
});
