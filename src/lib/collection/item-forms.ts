import { decodeHTML } from 'entities';

import { cleanLink } from '@/lib/stats-engine';

// The markup of an excerpt (COL-27): a comment; a script or a style with its content; a
// tag that ends a line or a block, which separates words; any other tag, which does not.
const COMMENT = /<!--[\s\S]*?-->/gu;
const SCRIPT_OR_STYLE = /<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/giu;
const BLOCK_TAG = /<\/?(?:p|br|hr|div|li|ul|ol|h[1-6]|blockquote|table|tr|td|th)\b[^>]*>/giu;
const OTHER_TAG = /<\/?[a-z][^>]*>/giu;
// A tag that the end of the text cuts: HTML drops it, and no complete tag is left once the
// loop of `withoutMarkup` ends, so its first candidate matches at once.
const UNFINISHED_TAG = /<\/?[a-z][^>]*$/iu;
const WHITE_SPACE = /\s+/gu;
// One character as Postgres counts it (`char_length`, COL-27): a code point, a surrogate
// pair kept whole.
const CHARACTER = /./gsu;
// The title key of COL-30: the marks that NFKD splits from their letters, and punctuation.
const MARKS = /\p{M}/gu;
const PUNCTUATION = /\p{P}/gu;

/**
 * The comparison form of a feed address (CL-COL-18, COL-07): the cleaning of COL-28,
 * which lower-cases the scheme and the host and removes a default port, the fragment and
 * the ad-tracking parameters, the path and the remaining query compared exactly. No
 * redirect is followed.
 */
export function feedUrlKey(feedUrl: string): string {
  return cleanLink(feedUrl);
}

/**
 * The form in which COL-30 compares titles: decomposed (NFKD), its diacritics removed,
 * in lower case, its punctuation removed and its white space collapsed.
 */
export function titleKey(title: string): string {
  return title
    .normalize('NFKD')
    .replaceAll(MARKS, '')
    .toLowerCase()
    .replaceAll(PUNCTUATION, '')
    .replaceAll(WHITE_SPACE, ' ')
    .trim();
}

/**
 * A text without its markup, removed again until none is left, since a removal can join
 * the pieces of another tag, as `<<b>i>` gives `<i>`, then without the unfinished tag
 * that the end of the text may cut.
 */
function withoutMarkup(markup: string): string {
  let text = markup;
  let previous: string;
  do {
    previous = text;
    text = text
      .replaceAll(COMMENT, ' ')
      .replaceAll(SCRIPT_OR_STYLE, ' ')
      .replaceAll(BLOCK_TAG, ' ')
      .replaceAll(OTHER_TAG, '');
  } while (text !== previous);
  return text.replace(UNFINISHED_TAG, '');
}

/**
 * An excerpt as COL-27 keeps it: its markup removed, its character references decoded as
 * HTML decodes those of a text (every named reference; a null, surrogate or out-of-range
 * code point as U+FFFD, which Postgres stores; 128 to 159 as Windows-1252), its white
 * space collapsed, then cut to `maxLength` characters (`collection.excerptMaxLength`)
 * without the space the cut may leave at its end; null when the feed gives none or only
 * markup, so that the article keeps its title alone.
 */
export function plainExcerpt(excerpt: string | null, maxLength: number): string | null {
  const text = decodeHTML(withoutMarkup(excerpt ?? ''))
    .replaceAll(WHITE_SPACE, ' ')
    .trim();
  const characters = text.match(CHARACTER) ?? [];
  return characters.length === 0 ? null : characters.slice(0, maxLength).join('').trimEnd();
}
