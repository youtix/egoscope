import { decodeHTML } from 'entities';

import { cleanLink } from '@/lib/stats-engine';

// The markup of an excerpt (COL-27), removed in one scan of its text: a comment; a script or
// a style with its content; a tag that ends a line or a block, which separates words; any
// other tag, which does not. A tag's name is compared in ASCII letters alone, as HTML does.
const BLOCK_NAMES: ReadonlySet<string> = new Set(
  'p br hr div li ul ol h1 h2 h3 h4 h5 h6 blockquote table tr td th'.split(' '),
);
// The end of the elements whose content goes with them, in ASCII letters of any case.
const RAW_TEXT_ENDS: ReadonlyMap<string, RegExp> = new Map([
  ['script', /<\/[Ss][Cc][Rr][Ii][Pp][Tt]\s*>/gu],
  ['style', /<\/[Ss][Tt][Yy][Ll][Ee]\s*>/gu],
]);
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const ASCII_LETTERS: ReadonlySet<string> = new Set(LETTERS);
// The characters of a tag's name after its first letter: ASCII letters, digits and `_`.
const NAME_CHARACTERS: ReadonlySet<string> = new Set(`${LETTERS}0123456789_`);
const TAG_START = '<';
const TAG_END = '>';
const END_TAG_MARK = '/';
const END_TAG_START = '</';
const COMMENT_START = '<!--';
const COMMENT_END = '-->';
const SEPARATOR = ' ';
const NONE = -1;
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
 * The removal of an excerpt's markup in one scan of its text, so that its cost stays linear
 * in the text's length. What it keeps holds no markup: a removal can join the pieces of
 * another tag, as `<<b>i>` gives `<i>`, so each character kept is looked at with those
 * before it, and a tag that the end of the text cuts is dropped.
 */
class MarkupRemoval {
  readonly #markup: string;
  // The characters kept, the first `#size` of them: a removal lowers the size, and later
  // characters write over those it removed.
  readonly #kept: string[] = [];
  #size = 0;
  #next = 0;
  // Where the tag being read starts among the characters kept.
  #tagStart = NONE;
  // Where a comment starts that no `-->` of the markup ends, while one may still form.
  #commentStart = NONE;
  // Whether the markup holds no `-->` after the scan's position.
  #commentEndMissing = false;
  // The elements whose content no end tag of the markup ends after the scan's position.
  readonly #rawTextEndMissing = new Set<string>();

  constructor(markup: string) {
    this.#markup = markup;
  }

  /** Looks at the character just kept outside a tag: it may start a tag, or start or end a comment. */
  #afterText(character: string): void {
    const length = this.#size;
    if (ASCII_LETTERS.has(character)) {
      this.#tagStart = this.#tagStartBefore(length - 1);
    } else if (this.#commentStart === NONE && this.#endsWith(COMMENT_START)) {
      this.#startComment(length - COMMENT_START.length);
    } else if (
      this.#commentStart !== NONE &&
      this.#endsWith(COMMENT_END) &&
      length - COMMENT_END.length >= this.#commentStart + COMMENT_START.length
    ) {
      this.#separateFrom(this.#commentStart);
      this.#commentStart = NONE;
    }
  }

  /** Where the tag starts whose name starts at `letter`, a `<` or a `</` before it, or none. */
  #tagStartBefore(letter: number): number {
    if (this.#kept[letter - 1] === TAG_START) {
      return letter - 1;
    }
    return this.#kept[letter - 1] === END_TAG_MARK && this.#kept[letter - 2] === TAG_START
      ? letter - 2
      : NONE;
  }

  /** Removes the comment that starts at `start` up to the first `-->` of the markup, else keeps it open. */
  #startComment(start: number): void {
    const end = this.#commentEndMissing ? NONE : this.#markup.indexOf(COMMENT_END, this.#next);
    if (end === NONE) {
      this.#commentEndMissing = true;
      this.#commentStart = start;
      return;
    }
    this.#separateFrom(start);
    this.#next = end + COMMENT_END.length;
  }

  /** Removes the tag that a `>` ends: a script or a style with its content, a block tag by a space. */
  #endTag(): void {
    const start = this.#tagStart;
    this.#tagStart = NONE;
    const isEndTag = this.#kept[start + 1] === END_TAG_MARK;
    const name = this.#nameAt(start + (isEndTag ? END_TAG_START : TAG_START).length);
    this.#cutAt(start);
    if ((!isEndTag && this.#skipsRawText(name)) || BLOCK_NAMES.has(name)) {
      this.#keep(SEPARATOR);
    }
  }

  /** The name of a tag, in lower case, that starts at `index` among the characters kept. */
  #nameAt(index: number): string {
    let end = index;
    while (NAME_CHARACTERS.has(this.#kept[end] ?? '')) {
      end += 1;
    }
    return this.#kept.slice(index, end).join('').toLowerCase();
  }

  /** Skips the content of the script or style `name` up to its end tag, if the markup holds one. */
  #skipsRawText(name: string): boolean {
    const end = RAW_TEXT_ENDS.get(name);
    if (end === undefined || this.#rawTextEndMissing.has(name)) {
      return false;
    }
    end.lastIndex = this.#next;
    const found = end.exec(this.#markup);
    if (found === null) {
      this.#rawTextEndMissing.add(name);
      return false;
    }
    this.#next = found.index + found[0].length;
    return true;
  }

  /** Whether the characters kept end with `text`. */
  #endsWith(text: string): boolean {
    const start = this.#size - text.length;
    for (let index = 0; index < text.length; index += 1) {
      if (this.#kept[start + index] !== text.charAt(index)) {
        return false;
      }
    }
    return true;
  }

  /** Replaces the characters kept from `start` by a space, which separates the words around them. */
  #separateFrom(start: number): void {
    this.#cutAt(start);
    this.#keep(SEPARATOR);
  }

  /** Drops the characters kept from `start`, if it is a position. */
  #cutAt(start: number): void {
    if (start !== NONE) {
      this.#size = start;
    }
  }

  /** Keeps `character` after the characters kept. */
  #keep(character: string): void {
    this.#kept[this.#size] = character;
    this.#size += 1;
  }

  /** The text without its markup. */
  text(): string {
    while (this.#next < this.#markup.length) {
      const character = this.#markup.charAt(this.#next);
      this.#next += 1;
      this.#keep(character);
      if (this.#tagStart === NONE) {
        this.#afterText(character);
      } else if (character === TAG_END) {
        this.#endTag();
      }
    }
    // A tag that the end of the text cuts: HTML drops it.
    this.#cutAt(this.#tagStart);
    return this.#kept.slice(0, this.#size).join('');
  }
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
  const text = decodeHTML(new MarkupRemoval(excerpt ?? '').text())
    .replaceAll(WHITE_SPACE, ' ')
    .trim();
  const characters = text.match(CHARACTER) ?? [];
  return characters.length === 0 ? null : characters.slice(0, maxLength).join('').trimEnd();
}
