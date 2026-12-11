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
// Anything but a letter or a digit ends a word: punctuation, apostrophes, hyphens, spaces.
const NOT_WORD = /[^\p{L}\p{N}]+/u;

/**
 * The words of `text`, folded so that case, accents and punctuation never count (DET-03):
 * lowercased, decomposed, its combining marks dropped, then split at every character that
 * is neither a letter nor a digit. An English possessive ("Varga's") and a French elision
 * ("d'Ashgrove") thus leave the name as a word of its own.
 */
function words(text: string): readonly string[] {
  return text
    .toLowerCase()
    .normalize('NFKD')
    .replaceAll(COMBINING_MARKS, '')
    .split(NOT_WORD)
    .filter((word) => word !== '');
}

/** The folded form of a name, its words between gaps; null for a name that holds no word. */
function foldedName(text: string): string | null {
  const found = words(text);
  return found.length === 0 ? null : `${WORD_GAP}${found.join(WORD_GAP)}${WORD_GAP}`;
}

/** Whether `haystack` cites `name` as whole words; never a missing name or one that holds no word. */
function isCited(haystack: string, name: string | null): boolean {
  const folded = name === null ? null : foldedName(name);
  return folded !== null && haystack.includes(folded);
}

/** The folded texts of an article, each word between gaps, the texts apart. */
function foldedTexts(texts: readonly string[]): string {
  const folded = texts.map((text) => words(text).join(WORD_GAP));
  return `${WORD_GAP}${folded.join(TEXT_GAP)}${WORD_GAP}`;
}

/** A name of a player that the article cites, by its folded form. */
type Citation = Readonly<{ playerId: string; name: string; isAmbiguous: boolean }>;

/**
 * Each folded name of each player that `haystack` cites as whole words, once per player
 * and name: a name that he holds both plainly and marked ambiguous counts as plain, since
 * in doubt the prefilter keeps the article (DET-05).
 */
function citationsIn(haystack: string, players: readonly SearchedPlayer[]): readonly Citation[] {
  const cited = new Map<string, Citation>();
  for (const { playerId, names } of players) {
    for (const { text, isAmbiguous } of names) {
      const name = foldedName(text);
      if (name === null || !haystack.includes(name)) {
        continue;
      }
      const key = `${playerId}${name}`;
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
  return isCited(foldedTexts(texts), name);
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
    players.filter(({ teamName }) => isCited(haystack, teamName)).map(({ playerId }) => playerId),
  );
  const clued = new Set(citations.filter((citation) => hasClue(citation, citations, teamsCited)));
  const recognized = new Set(
    [...Map.groupBy(citations, ({ name }) => name).values()].flatMap((holders) =>
      recognizedBy(holders, clued),
    ),
  );
  return players.map(({ playerId }) => playerId).filter((playerId) => recognized.has(playerId));
}
