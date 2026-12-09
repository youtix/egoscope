import { describe, expect, it } from 'vitest';

import { fieldText, MAX_FIELD_CHARS, withoutControlCharacters } from './syndication-fields';
import { feedIn } from './syndication-xml';

import type { FeedItem } from './types';

const COURTSIDE = 'https://courtside.example.test/feed.xml';
const XML_TYPE = 'application/xml';

const bytesOf = (text: string): Uint8Array => new TextEncoder().encode(text);

/** An RSS 2.0 document whose channel holds `items`, after `declaration`. */
const rss = (items: string, declaration = ''): string =>
  `${declaration}<rss version="2.0"><channel><title>Invented</title>${items}</channel></rss>`;

/** An item that gives `fields` and lacks every other. */
const item = (fields: Partial<FeedItem>): FeedItem => ({
  identifier: null,
  link: null,
  title: null,
  publishedAt: null,
  updatedAt: null,
  language: null,
  originOutlet: null,
  excerpt: null,
  ...fields,
});

describe('fieldText', () => {
  it('[TRV-17] keeps at most MAX_FIELD_CHARS characters of a field, never half of a surrogate pair', () => {
    expect(MAX_FIELD_CHARS).toBe(65_536);
    expect(
      [
        'a'.repeat(MAX_FIELD_CHARS + 1),
        'a'.repeat(MAX_FIELD_CHARS),
        `${'a'.repeat(MAX_FIELD_CHARS - 1)}🏀`,
        `${'a'.repeat(MAX_FIELD_CHARS - 2)}🏀b`,
        ` ${'a'.repeat(MAX_FIELD_CHARS)} `,
      ].map((text) => fieldText(text)),
    ).toStrictEqual([
      'a'.repeat(MAX_FIELD_CHARS),
      'a'.repeat(MAX_FIELD_CHARS),
      'a'.repeat(MAX_FIELD_CHARS - 1),
      `${'a'.repeat(MAX_FIELD_CHARS - 2)}🏀`,
      'a'.repeat(MAX_FIELD_CHARS),
    ]);
  });

  it('[TRV-17] drops the C0 control characters but the tab and the line ends, then trims, and gives null when nothing is left', () => {
    expect(
      [
        'H\u{1}i',
        '\u{0}\u{1}\u{8}\u{B}\u{C}\u{E}\u{1F}',
        ' \u{1} Two words \u{1F}\n',
        'a\tb\nc\rd\u{7F}e\u{9F}f g',
        null,
        undefined,
      ].map((text) => fieldText(text)),
    ).toStrictEqual(['Hi', null, 'Two words', 'a\tb\nc\rd\u{7F}e\u{9F}f g', null, null]);
    expect(withoutControlCharacters('\t\u{0}a\u{1F}\n')).toBe('\ta\n');
  });
});

describe('the text fields that the reader gives', () => {
  it('[TRV-17] drops from every field the control characters that an XML 1.1 document writes as references, but the tab and the line ends', () => {
    const controls = '&#1;&#8;&#11;&#12;&#14;&#31;';
    const items = [
      '<item rdf:about="r&#2;1" xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"/>',
      '<item xml:lang="e&#3;n"><guid>g&#4;1</guid><link>https://courtside.example.test/a&#5;</link><title>H&#1;i</title></item>',
      `<item><title>${controls}</title><language>f${controls}r</language><source>O&#6;ut</source><description>E&#7;x</description></item>`,
      '<item><title>a&#9;b&#10;c&#13;d&#127;e&#159;f</title></item>',
    ].join('');
    const document = feedIn(bytesOf(rss(items, '<?xml version="1.1"?>')), XML_TYPE, COURTSIDE);

    expect(document).toStrictEqual({
      ok: true,
      feed: {
        language: null,
        items: [
          item({ identifier: 'r1' }),
          item({
            identifier: 'g1',
            link: 'https://courtside.example.test/a',
            title: 'Hi',
            language: 'en',
          }),
          item({ language: 'fr', originOutlet: 'Out', excerpt: 'Ex' }),
          item({ title: 'a\tb\nc\rd\u{7F}e\u{9F}f' }),
        ],
      },
    });
  });

  it('[TRV-17] answers a title holding U+0000, as a character or a reference, as unreadable', () => {
    const titles = ['a\u{0}b', 'a&#0;b', 'a&#x0;b'];

    expect(
      titles.map((title) => {
        const document = feedIn(
          bytesOf(rss(`<item><title>${title}</title></item>`, '<?xml version="1.1"?>')),
          XML_TYPE,
          COURTSIDE,
        );
        return document.ok ? document.feed : document.error;
      }),
    ).toStrictEqual(titles.map(() => ({ kind: 'unreadable' })));
  });

  it('[TRV-17] keeps at most MAX_FIELD_CHARS characters of a title that a feed gives', () => {
    const title = 'a'.repeat(MAX_FIELD_CHARS + 1);
    const document = feedIn(
      bytesOf(rss(`<item><title>${title}</title></item>`)),
      XML_TYPE,
      COURTSIDE,
    );

    expect(document).toStrictEqual({
      ok: true,
      feed: { language: null, items: [item({ title: 'a'.repeat(MAX_FIELD_CHARS) })] },
    });
  });
});
