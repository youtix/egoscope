// The pure name matcher of the prefilter (DET-03, DET-04, DET-05): which followed players
// an article's texts cite. Split from prefilter.ts for its size; internal to the module.

/** One name that the prefilter searches for a player: his display name or a variant. */
export type SearchedName = Readonly<{ text: string; isAmbiguous: boolean }>;

/** An active player as the matcher searches him: his names and his team's name, if known. */
export type SearchedPlayer = Readonly<{
  playerId: string;
  names: readonly SearchedName[];
  teamName: string | null;
}>;

// What separates two words once the texts are folded; never part of a word, so that a
// name never spans two texts, such as the end of a title and the start of an excerpt.
const WORD_GAP = ' ';
const TEXT_GAP = ' | ';
// The marks that the canonical decomposition splits from their letters: accents, cedillas.
const COMBINING_MARKS = /\p{M}+/gu;
// The invisible format characters, such as the soft hyphen that a feed may carry inside a
// word ("Var&shy;ga"): deleted, so that they never split a word.
const FORMAT_CHARACTERS = /\p{Cf}+/gu;
// The letters that the decomposition leaves whole, each as the press writes it without its
// mark, and the apostrophe that Unicode counts as a letter, as the plain one.
const LETTER_FOLDS: readonly (readonly [string, string])[] = [
  ['ø', 'o'],
  ['ł', 'l'],
  ['đ', 'd'],
  ['æ', 'ae'],
  ['œ', 'oe'],
  ['ß', 'ss'],
  ['ı', 'i'],
  ['ʼ', '’'],
];
// Anything but a letter or a digit ends a word: punctuation, apostrophes, hyphens, spaces.
const NOT_WORD = /[^\p{L}\p{N}]+/u;
// The marks that the second reading deletes, so that "T.J." and "TJ" read alike, and
// "Jean-Luc" and "JeanLuc"; the apostrophes, which the third reading deletes too, so that
// "D'Arcy" and "DArcy" read alike.
const PERIODS_AND_HYPHENS = /[.\p{Pd}]/gu;
const APOSTROPHES = /['‘’]/gu;

/** The words of a reading, split at every character that is neither a letter nor a digit. */
const wordsOf = (reading: string): Words => reading.split(NOT_WORD).filter((word) => word !== '');

/** The three readings of a text, each as its words. */
type Words = readonly string[];
type Readings = readonly [Words, Words, Words];

/**
 * The readings of `text`, each a list of words, folded so that case, accents and
 * punctuation never count (DET-03): its format characters deleted, lowercased, decomposed, its combining marks dropped and
 * its other marked letters written plain, then split at every character that is neither a
 * letter nor a digit; first with every mark as a gap, so that an English possessive
 * ("Varga's") and a French elision ("d'Ashgrove") leave the name as a word of its own; then
 * with its periods and hyphens deleted; then with its apostrophes deleted too.
 */
function readings(text: string): Readings {
  let plain = text
    .replaceAll(FORMAT_CHARACTERS, '')
    .toLowerCase()
    .normalize('NFKD')
    .replaceAll(COMBINING_MARKS, '');
  for (const [letter, written] of LETTER_FOLDS) {
    plain = plain.split(letter).join(written);
  }
  const joined = plain.replaceAll(PERIODS_AND_HYPHENS, '');
  return [wordsOf(plain), wordsOf(joined), wordsOf(joined.replaceAll(APOSTROPHES, ''))];
}

/** Words as a name to find: between gaps, so that only whole words match. */
const asName = (words: readonly string[]): string =>
  `${WORD_GAP}${words.join(WORD_GAP)}${WORD_GAP}`;

/**
 * The name `text` as `haystack` cites it, by the words of its last reading joined with no
 * gap, which tells two names apart only by their letters (DET-03), so that "Jean-Luc" and
 * "Jean Luc", or "T.J." and "T. J.", are one name; when any of its readings is found there
 * as whole words. Null otherwise, and for a name that holds no word.
 */
function citedName(haystack: string, text: string): string | null {
  const [plain, joined, unmarked] = readings(text);
  return unmarked.length > 0 &&
    [plain, joined, unmarked].some((words) => haystack.includes(asName(words)))
    ? unmarked.join('')
    : null;
}

/** The folded texts of an article, each reading of each text apart, each word between gaps. */
function foldedTexts(texts: readonly string[]): string {
  const folded = texts.flatMap((text) => readings(text).map((words) => words.join(WORD_GAP)));
  return `${WORD_GAP}${folded.join(TEXT_GAP)}${WORD_GAP}`;
}

/** A name of a player that the article cites, by the letters of its last reading. */
type Citation = Readonly<{ playerId: string; name: string; isAmbiguous: boolean }>;

/**
 * Each name of each player that `haystack` cites as whole words, once per player and
 * name, two names whose letters read alike being one: a name that he holds both plainly
 * and marked ambiguous counts as plain, since in doubt the prefilter keeps the article
 * (DET-05).
 */
function citationsIn(haystack: string, players: readonly SearchedPlayer[]): readonly Citation[] {
  const cited = new Map<string, Citation>();
  for (const { playerId, names } of players) {
    for (const { text, isAmbiguous } of names) {
      const name = citedName(haystack, text);
      if (name === null) {
        continue;
      }
      const key = `${playerId}${WORD_GAP}${name}`;
      const known = cited.get(key);
      cited.set(key, { playerId, name, isAmbiguous: isAmbiguous && (known?.isAmbiguous ?? true) });
    }
  }
  return [...cited.values()];
}

/** Whether the article holds a clue of `playerId` besides `name`: another of his names, or his team's (DET-04). */
function hasClue(
  citation: Citation,
  citations: readonly Citation[],
  teamsCited: ReadonlySet<string>,
): boolean {
  return (
    teamsCited.has(citation.playerId) ||
    citations.some((other) => other.playerId === citation.playerId && other.name !== citation.name)
  );
}

/**
 * The players whom one cited name recognizes (DET-04, CL-DET-29): those of its holders
 * that the article gives a clue of, when it gives one of any; otherwise every holder for
 * whom the name is not ambiguous, a shared name recognizing each of them.
 */
function recognizedBy(
  holders: readonly Citation[],
  clued: ReadonlySet<Citation>,
): readonly string[] {
  const withClue = holders.filter((holder) => clued.has(holder));
  const recognized =
    withClue.length > 0 ? withClue : holders.filter((holder) => !holder.isAmbiguous);
  return recognized.map((holder) => holder.playerId);
}

/**
 * Whether an article's `texts` cite `name` as whole words, with the folding of
 * `matchNames` (DET-03): what limits a re-prefilter to the articles of one new variant
 * (DET-07).
 */
export function isNameCited(texts: readonly string[], name: string): boolean {
  return citedName(foldedTexts(texts), name) !== null;
}

/**
 * The players that an article's `texts` (its title and excerpt) cite, among `players`
 * (DET-03, DET-04, DET-05, CL-DET-29): each name found only as whole words, whatever the
 * case, the accents and the punctuation, an English possessive or a French elision
 * included. A name marked ambiguous recognizes its player only with a clue: another of
 * his names, or his team's name. A name that several players hold recognizes each of
 * them, unless the article gives a clue of some of them only, then only those. In doubt,
 * the article is kept. Gives the recognized players' identifiers in the order of
 * `players`.
 */
export function matchNames(
  texts: readonly string[],
  players: readonly SearchedPlayer[],
): readonly string[] {
  const haystack = foldedTexts(texts);
  const citations = citationsIn(haystack, players);
  const teamsCited = new Set(
    players
      .filter(({ teamName }) => teamName !== null && citedName(haystack, teamName) !== null)
      .map(({ playerId }) => playerId),
  );
  const clued = new Set(citations.filter((citation) => hasClue(citation, citations, teamsCited)));
  const recognized = new Set(
    [...Map.groupBy(citations, ({ name }) => name).values()].flatMap((holders) =>
      recognizedBy(holders, clued),
    ),
  );
  return players.map(({ playerId }) => playerId).filter((playerId) => recognized.has(playerId));
}
