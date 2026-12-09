import { describe, expect, it } from 'vitest';

import { feedUrlKey, plainExcerpt, titleKey } from './item-forms';

// The default length of an excerpt, collection.excerptMaxLength (H-COL-03).
const EXCERPT_LENGTH = 500;
// The tags that end a line or a block, with the first and the last heading.
const BLOCK_TAGS = 'p br hr div li ul ol h1 h6 blockquote table tr td th'.split(' ');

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

  it('[COL-27] counts the decoded characters toward the cut and leaves no space at its end', () => {
    expect(plainExcerpt('&eacute;&eacute;&eacute;', 2)).toBe('éé');
    expect(plainExcerpt('abcd efgh', 5)).toBe('abcd');
  });
});
