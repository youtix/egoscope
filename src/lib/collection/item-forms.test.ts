import { decodeHTML } from 'entities';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { feedUrlKey, plainExcerpt, titleKey } from './item-forms';

// The default length of an excerpt, collection.excerptMaxLength (H-COL-03).
const EXCERPT_LENGTH = 500;
// The tags that end a line or a block.
const BLOCK_TAGS = 'p br hr div li ul ol h1 h2 h3 h4 h5 h6 blockquote table tr td th'.split(' ');

// The removal of markup as it was before its one scan, the reference of the properties: its
// patterns scan to the end of the text from each `<` that opens no finished tag, and it
// repeats its replacements once per nested join, so that its cost grows with the square of
// the text's length.
const REFERENCE_COMMENT = /<!--[\s\S]*?-->/gu;
const REFERENCE_SCRIPT_OR_STYLE = /<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/giu;
const REFERENCE_BLOCK_TAG =
  /<\/?(?:p|br|hr|div|li|ul|ol|h[1-6]|blockquote|table|tr|td|th)\b[^>]*>/giu;
const REFERENCE_OTHER_TAG = /<\/?[a-z][^>]*>/giu;
const REFERENCE_UNFINISHED_TAG = /<\/?[a-z][^>]*$/iu;
const REFERENCE_WHITE_SPACE = /\s+/gu;
const REFERENCE_CHARACTER = /./gsu;

/** The text of `markup` without its markup, as the reference removes it. */
function referenceWithoutMarkup(markup: string): string {
  let text = markup;
  let previous: string;
  do {
    previous = text;
    text = text
      .replaceAll(REFERENCE_COMMENT, ' ')
      .replaceAll(REFERENCE_SCRIPT_OR_STYLE, ' ')
      .replaceAll(REFERENCE_BLOCK_TAG, ' ')
      .replaceAll(REFERENCE_OTHER_TAG, '');
  } while (text !== previous);
  return text.replace(REFERENCE_UNFINISHED_TAG, '');
}

/** An excerpt of the default length as the reference keeps it. */
function referenceExcerpt(excerpt: string | null): string | null {
  const text = decodeHTML(referenceWithoutMarkup(excerpt ?? ''))
    .replaceAll(REFERENCE_WHITE_SPACE, ' ')
    .trim();
  const characters = text.match(REFERENCE_CHARACTER) ?? [];
  return characters.length === 0 ? null : characters.slice(0, EXCERPT_LENGTH).join('').trimEnd();
}

// Plain words, and markup that is well formed: tags, block tags, comments, scripts and styles.
const WORDS = ['Ilan', 'signs,', '28', 'x', '3 < 5', 'a > b', '&amp;', 'Crónica'];
const MARKUP = [
  '<b>',
  '</b>',
  '<em class="x">',
  '</em>',
  '<a href="https://x.example.test/a">',
  '</a>',
  '<IMG src="x"/>',
  '<p>',
  '</P>',
  '<br/>',
  '<li>',
  '</h2>',
  '<div class="x">',
  '<p-x>',
  '<h7>',
  '<!-- note -->',
  '<!---->',
  '<script>var x = 1;</script>',
  '<STYLE media="print">p {}</style >',
  '<Script>var y = "<p>";</SCRIPT>',
];
const WELL_FORMED = fc
  .array(fc.tuple(fc.constantFrom(...WORDS, ...MARKUP), fc.constantFrom('', ' ', '\n')), {
    size: 'medium',
  })
  .map((parts) => parts.flat().join(''));
// The characters of the short texts that the second property draws, in which a removal can
// join the pieces of a tag or of a comment, and their longest length.
const JOINING = ['<', '>', '/', '!', '-', ' ', 'a', 'b', 'p', 's', 'i'];
const JOINING_MAX_LENGTH = 12;
const JOINING_TEXT = fc.string({
  unit: fc.constantFrom(...JOINING),
  maxLength: JOINING_MAX_LENGTH,
  size: 'max',
});

// The longest excerpt that the press feeds give, MAX_FIELD_CHARS of their reader (TRV-17).
const FIELD_CHARS = 65_536;
// The length of the hostile texts measured before the scan, and the copies of `<script>`
// and the depth of nested tags that were measured.
const HOSTILE_CHARS = 40_000;
const HOSTILE_SCRIPTS = 6000;
const HOSTILE_DEPTH = 6000;
// Each hostile text took between half a second and three before the scan. A scan of one of
// the longest takes 15 ms at most on a GitHub runner and a few tens on a loaded machine,
// while a scan that searched again for the end of a script that it did not find took 164 ms
// there for `<script>` repeated, and over 300 ms on a developer's machine for `<style></`
// repeated, against 13 ms at most with the search remembered. The fastest of a few runs is
// measured, so that a pause of the machine does not count.
const REMOVAL_BUDGET_MS = 100;
const TIMED_RUNS = 3;

/** `unit` repeated as often as `chars` characters allow. */
const filled = (unit: string, chars: number): string =>
  unit.repeat(Math.floor(chars / unit.length));

/** The excerpt of `text`, and whether the fastest of `TIMED_RUNS` removals of its markup stays within the budget. */
function timedExcerpt(text: string): { excerpt: string | null; isWithinBudget: boolean } {
  const durations = Array.from({ length: TIMED_RUNS }, () => {
    const started = performance.now();
    plainExcerpt(text, EXCERPT_LENGTH);
    return performance.now() - started;
  });
  return {
    excerpt: plainExcerpt(text, EXCERPT_LENGTH),
    isWithinBudget: Math.min(...durations) < REMOVAL_BUDGET_MS,
  };
}

/** Tags nested `depth` deep, each joined by the removal of the one inside it. */
const nested = (depth: number): string => `${'<'.repeat(depth)}b>${'i>'.repeat(depth)}`;

/** The hostile texts of `chars` characters at most, and what each gives. */
const hostile = (chars: number): readonly (readonly [string, string | null])[] => [
  [filled('<a', chars), null],
  [filled('<!--', chars), '<!--'.repeat(EXCERPT_LENGTH / '<!--'.length)],
  [filled('<p', chars), null],
  [filled('<script>', chars), null],
  [nested(Math.floor((chars - 'b>'.length) / ('<'.length + 'i>'.length))), 'i>'],
  [filled('<!--a-<b>->', chars), null],
];

describe('the forms in which collection compares and keeps an item', () => {
  it('[CL-COL-18] compares feed addresses with scheme and host in lower case, without default port, fragment or ad-tracking parameters', () => {
    expect(
      feedUrlKey(
        'HTTPS://Feeds.Example.TEST:443/Hoops/Feed.XML?utm_source=x&Edition=US&FBCLID=1#top',
      ),
    ).toBe('https://feeds.example.test/Hoops/Feed.XML?Edition=US');
    expect(feedUrlKey('http://feeds.example.test:8080/hoops.xml?b=2&a=1')).toBe(
      'http://feeds.example.test:8080/hoops.xml?b=2&a=1',
    );
  });

  it('[COL-30] builds the title key from the compatibility decomposition, without marks, case, punctuation or extra spaces', () => {
    expect(titleKey("  L'Équipe — ＳＴＡＲ’s 40-point\tﬁnale!  ")).toBe(
      'lequipe stars 40point finale',
    );
    expect(titleKey('Ça « marche » : où ?')).toBe('ca marche ou');
    // An enclosing mark (U+20DD) and a spacing mark (U+0903) go as a nonspacing one does.
    expect(titleKey('Ace\u{20DD} Star\u{903}')).toBe('ace star');
  });

  it('[COL-27] removes comments, scripts, styles and tags, a block tag separating words', () => {
    expect(
      plainExcerpt(
        '<p>First</p><p>Second <b>bold</b>, <a href="x">link</a></p>a<!-- <p>hidden</p> -->b<script>var y = 1;</script>c<style>p {}</style>d',
        EXCERPT_LENGTH,
      ),
    ).toBe('First Second bold, link a b c d');
    expect(plainExcerpt('Hel<i>lo</i> <strong>Star</strong>, 28', EXCERPT_LENGTH)).toBe(
      'Hello Star, 28',
    );
    expect(plainExcerpt('3 < 5 and 7 > 2', EXCERPT_LENGTH)).toBe('3 < 5 and 7 > 2');
    expect(plainExcerpt('<<b>i>Hello<<b>/i>', EXCERPT_LENGTH)).toBe('Hello');
  });

  it('[COL-27] removes tags of any case, and ends each comment, script or style at its own end', () => {
    expect(
      plainExcerpt(
        '<P>First</P><P>Second <B>bold</B>, <A HREF="x">link</A></P>a<!-- <P>hidden</P> -->b<SCRIPT>var y = 1;</SCRIPT>c<Style>p {}</Style>d',
        EXCERPT_LENGTH,
      ),
    ).toBe('First Second bold, link a b c d');
    // The text between two comments, or between two scripts or styles, is kept.
    expect(plainExcerpt('a<!-- wp:paragraph -->b<!-- /wp:paragraph -->c', EXCERPT_LENGTH)).toBe(
      'a b c',
    );
    expect(
      plainExcerpt(
        'a<script>var x = 1;</script>b<style>p {}</style>c<script>var z = 2;</script>d',
        EXCERPT_LENGTH,
      ),
    ).toBe('a b c d');
  });

  it('[COL-27] ends a script or a style only at its own closing tag, spaces before its > included', () => {
    expect(
      plainExcerpt('a<script>var x = 1;</script >b<style>p {}</style\n>c', EXCERPT_LENGTH),
    ).toBe('a b c');
    expect(plainExcerpt('a<script>document.write("</style>");</script>b', EXCERPT_LENGTH)).toBe(
      'a b',
    );
    expect(
      plainExcerpt(
        'a<script type="module">var x =\n1;</script>b<!-- one\nline -->c<style media="print">p\n{}</style>d',
        EXCERPT_LENGTH,
      ),
    ).toBe('a b c d');
    // A tag whose name only starts with script or style is any other tag.
    expect(plainExcerpt('a<stylex>b</stylex>c<style>p {}</style>d', EXCERPT_LENGTH)).toBe('abc d');
  });

  it('[COL-27] takes a tag for a block tag only when its whole name is one', () => {
    expect(
      plainExcerpt(
        'Hel<picture>lo</picture> <progress>x</progress>y <link rel="x">z<h7>w</h7>v <divider>u</divider>t',
        EXCERPT_LENGTH,
      ),
    ).toBe('Hello xy zwv ut');
  });

  it.each(BLOCK_TAGS)('[COL-27] separates the words around a <%s> tag', (tag) => {
    expect(plainExcerpt(`a<${tag} class="x">b</${tag}>c<${tag}/>d`, EXCERPT_LENGTH)).toBe(
      'a b c d',
    );
    const upper = tag.toUpperCase();
    expect(plainExcerpt(`a<${upper}>b</${upper}>c<${upper}/>d`, EXCERPT_LENGTH)).toBe('a b c d');
  });

  it('[COL-27] decodes the character references as HTML does and keeps a name that names none', () => {
    expect(
      plainExcerpt(
        '&amp; &AMP; &lt;b&gt; &quot;x&quot; &apos;y&apos; a&nbsp;b &#233; &#xE9; &#XE9; &#x1F3C0; &#55295; &#57344; &#x10FFFF;',
        EXCERPT_LENGTH,
      ),
    ).toBe('& & <b> "x" \'y\' a b é é é 🏀 \u{D7FF} \u{E000} \u{10FFFF}');
    expect(
      plainExcerpt('L&rsquo;&eacute;quipe &hellip; &mdash; &laquo;x&raquo; &copy;', EXCERPT_LENGTH),
    ).toBe('L’équipe … — «x» ©');
    // HTML decodes the legacy names without their semicolon in a text.
    expect(plainExcerpt('&copy 2026 a&nbspb &amp c &lt;', EXCERPT_LENGTH)).toBe('© 2026 a b & c <');
    // HTML reads 128 to 159 as Windows-1252, and a null, surrogate or out-of-range code
    // point as U+FFFD: Postgres refuses U+0000 in a text.
    expect(plainExcerpt('&#146; &#128; &#x9F;', EXCERPT_LENGTH)).toBe('’ € Ÿ');
    expect(plainExcerpt('&unknown; &#0; &#xD800; &#xDFFF; &#1114112; AT&T', EXCERPT_LENGTH)).toBe(
      '&unknown; \u{FFFD} \u{FFFD} \u{FFFD} \u{FFFD} AT&T',
    );
  });

  it('[COL-27] cuts at a character, never inside one, and gives null for no excerpt or markup alone', () => {
    expect(plainExcerpt(`${'a'.repeat(4)}🏀b`, 5)).toBe('aaaa🏀');
    expect(plainExcerpt(null, EXCERPT_LENGTH)).toBeNull();
    expect(plainExcerpt('', EXCERPT_LENGTH)).toBeNull();
    expect(plainExcerpt('<p> </p>\n<br>', EXCERPT_LENGTH)).toBeNull();
    expect(plainExcerpt('<p>x</p>', EXCERPT_LENGTH)).toBe('x');
  });

  it('[COL-27] drops a tag that the end of the text cuts', () => {
    expect(plainExcerpt('Read the <a href="https://news.example.test/sto', EXCERPT_LENGTH)).toBe(
      'Read the',
    );
    expect(plainExcerpt('Read the <A HREF="x', EXCERPT_LENGTH)).toBe('Read the');
    expect(plainExcerpt('Final score </b', EXCERPT_LENGTH)).toBe('Final score');
    expect(plainExcerpt('<p', EXCERPT_LENGTH)).toBeNull();
  });

  it('[COL-27] keeps an encoded bracket and a bracket that no tag name follows', () => {
    expect(plainExcerpt('x &lt;b', EXCERPT_LENGTH)).toBe('x <b');
    expect(plainExcerpt('3 < 5 and 7 > 2', EXCERPT_LENGTH)).toBe('3 < 5 and 7 > 2');
    expect(plainExcerpt('I <3 it', EXCERPT_LENGTH)).toBe('I <3 it');
    expect(plainExcerpt('Score 3 <', EXCERPT_LENGTH)).toBe('Score 3 <');
  });

  it('[COL-27] reads a tag name in ASCII letters, digits and `_` alone, as HTML does', () => {
    // A long s and a Kelvin sign match `s` and `k` only by Unicode case folding.
    expect(plainExcerpt('a <\u{17F} b> c', EXCERPT_LENGTH)).toBe('a <\u{17F} b> c');
    expect(plainExcerpt('a <\u{212A}> c', EXCERPT_LENGTH)).toBe('a <\u{212A}> c');
    // A tag whose name holds a Kelvin sign is no block tag, and a long s starts no tag.
    expect(
      plainExcerpt('a<\u{17F}cript>b</\u{17F}cript>c<bloc\u{212A}quote>d', EXCERPT_LENGTH),
    ).toBe('a<\u{17F}cript>b</\u{17F}cript>cd');
    expect(plainExcerpt('a<p_x>b<h1x>c<p-x>d', EXCERPT_LENGTH)).toBe('abc d');
    expect(plainExcerpt('either/or > neither', EXCERPT_LENGTH)).toBe('either/or > neither');
  });

  it('[COL-27] ends a script or a style only at an end tag named in ASCII letters', () => {
    // A long s matches `s` only by Unicode case folding: the content runs to the next end tag.
    expect(plainExcerpt('a<script>b</\u{17F}cript>c</script>d', EXCERPT_LENGTH)).toBe('a d');
    expect(plainExcerpt('a<style>b</\u{17F}tyle>c</style>d', EXCERPT_LENGTH)).toBe('a d');
  });

  it('[COL-27] ends a script or a style at its end tag in any case, never at an end tag alone', () => {
    expect(
      plainExcerpt(
        'a<script>1</ScRiPt>b<script>2</sCrIpT>c<style>3</StYlE>d<style>4</sTyLe>e',
        EXCERPT_LENGTH,
      ),
    ).toBe('a b c d e');
    expect(plainExcerpt('a</script>b</script>c', EXCERPT_LENGTH)).toBe('abc');
    expect(plainExcerpt('a<script>var b', EXCERPT_LENGTH)).toBe('avar b');
  });

  it('[COL-27] keeps a comment that nothing ends, and an end without its comment', () => {
    expect(plainExcerpt('Score <!-- 1 to 2', EXCERPT_LENGTH)).toBe('Score <!-- 1 to 2');
    expect(plainExcerpt('a-->b', EXCERPT_LENGTH)).toBe('a-->b');
    // The end of a comment starts after its `<!--`.
    expect(plainExcerpt('a<!-->b', EXCERPT_LENGTH)).toBe('a<!-->b');
    expect(plainExcerpt('a<!--->b', EXCERPT_LENGTH)).toBe('a<!--->b');
  });

  it('[COL-27] removes a comment whose start or end a removal joins', () => {
    expect(plainExcerpt('a<!--b-<i>->c', EXCERPT_LENGTH)).toBe('a c');
    expect(plainExcerpt('a<!--b<!--c-<i>->d', EXCERPT_LENGTH)).toBe('a d');
    expect(plainExcerpt('a<!<i>--b--<i>>c', EXCERPT_LENGTH)).toBe('a c');
  });

  it('[COL-27] removes the markup of well-formed texts as the reference does', () => {
    fc.assert(
      fc.property(WELL_FORMED, (text) => {
        expect(plainExcerpt(text, EXCERPT_LENGTH)).toBe(referenceExcerpt(text));
      }),
    );
  });

  it('[COL-27] leaves no markup that the reference would remove, whatever a removal joins', () => {
    fc.assert(
      fc.property(JOINING_TEXT, (text) => {
        const excerpt = plainExcerpt(text, EXCERPT_LENGTH);
        expect(referenceExcerpt(excerpt)).toBe(excerpt);
      }),
    );
  });

  it('[COL-27] removes the markup of hostile texts in time linear in their length', () => {
    const texts = [
      ...hostile(HOSTILE_CHARS).slice(0, 3),
      ['<script>'.repeat(HOSTILE_SCRIPTS), null] as const,
      [nested(HOSTILE_DEPTH), 'i>'] as const,
      ...hostile(FIELD_CHARS),
      [filled('<style></', FIELD_CHARS), '</'.repeat(EXCERPT_LENGTH / '</'.length)] as const,
    ];
    const outcomes = texts.map(([text]) => timedExcerpt(text));

    expect(texts.map(([text]) => text.length)).toStrictEqual([
      40_000, 40_000, 40_000, 48_000, 18_002, 65_536, 65_536, 65_536, 65_536, 65_534, 65_527,
      65_529,
    ]);
    expect(outcomes).toStrictEqual(texts.map(([, excerpt]) => ({ excerpt, isWithinBudget: true })));
  });

  it('[COL-27] counts the decoded characters toward the cut and leaves no space at its end', () => {
    expect(plainExcerpt('&eacute;&eacute;&eacute;', 2)).toBe('éé');
    expect(plainExcerpt('abcd efgh', 5)).toBe('abcd');
  });
});
