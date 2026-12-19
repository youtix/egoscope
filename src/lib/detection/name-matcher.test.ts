import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { isNameCited, matchNames } from './name-matcher';

import type { SearchedName, SearchedPlayer } from './name-matcher';

// Invented players: A and B share the first name "Dario", which each may mark ambiguous.
const A = 'player-a';
const B = 'player-b';
const C = 'player-c';
const plain = (text: string): SearchedName => ({ text, isAmbiguous: false });
const ambiguous = (text: string): SearchedName => ({ text, isAmbiguous: true });
const player = (
  playerId: string,
  names: readonly SearchedName[],
  teamName: string | null = null,
): SearchedPlayer => ({ playerId, names, teamName });

const VARGA = player(A, [plain('Ansel Varga'), plain('Varga')]);
const ASH = player(A, [plain('Ash')]);
const ELIO = player(A, [plain('Élio Marsh')]);
const FULL_NAME = player(A, [plain('Ansel Varga')]);
const NO_WORD = player(A, [plain('!!!'), ambiguous('Ash')], '...');
const AMBIGUOUS_ASH = player(A, [plain('Ansel Varga'), ambiguous('Ash')], 'Comets');
const TWO_AMBIGUOUS = player(A, [ambiguous('Ash'), ambiguous('Flash')]);
const PLAIN_AND_AMBIGUOUS = player(A, [plain('ash'), ambiguous('Ash')]);
// The same name marked ambiguous first, then plain in another spelling.
const AMBIGUOUS_AND_PLAIN = player(A, [ambiguous('Élio'), plain('Elio')]);
// One ambiguous name in two spellings that differ only by their periods, or their apostrophe.
const INITIALS_TWICE = player(A, [ambiguous('T.J.'), ambiguous('TJ')]);
const ELISION_TWICE = player(A, [ambiguous("D'Arcy"), ambiguous('DArcy')]);
// One ambiguous name in two spellings that differ only by a space.
const HYPHEN_OR_SPACE = player(A, [ambiguous('Jean-Luc'), ambiguous('Jean Luc')]);
const INITIALS_SPACED = player(A, [ambiguous('T.J.'), ambiguous('T. J.')]);
const ACCENTED_TEAM = player(A, [ambiguous('Ash')], 'Hérons');
const SHARED = [
  player(A, [plain('Dario Castell'), plain('Dario')], 'Comets'),
  player(B, [plain('Dario Lindqvist'), plain('Dario')], 'Otters'),
];
const SHARED_AMBIGUOUS_FOR_A = [
  player(A, [ambiguous('Dario')], 'Comets'),
  player(B, [plain('Dario')], 'Otters'),
];
const SHARED_AMBIGUOUS = [player(A, [ambiguous('Dario')]), player(B, [ambiguous('Dario')])];
// A and C share "Dario", which B, searched between them, does not hold.
const IN_ORDER = [
  player(A, [plain('Dario')]),
  player(B, [plain('Ansel')]),
  player(C, [plain('Dario')]),
];

/** The players among `players` recognized in each title, an article holding no excerpt. */
const inTitles = (titles: readonly string[], players: readonly SearchedPlayer[]) =>
  titles.map((title) => matchNames([title], players));

// Fillers made of letters that "ash" lacks, so that a filler never is the nickname itself.
const FILLER_LETTERS = ['b', 'c', 'd', 'e', 'f', 'g', 'i', 'j', 'k', 'l', 'm', 'n', 'o'];
const filler = fc
  .array(fc.constantFrom(...FILLER_LETTERS), { minLength: 1, maxLength: 8 })
  .map((letters) => letters.join(''));
const fillers = fc.array(filler, { maxLength: 6 }).map((words) => words.join(' '));
// The letters glued to a nickname: before it, after it, or both.
const NOTHING = fc.constant('');
const SIDES = fc.oneof(
  fc.tuple(filler, NOTHING),
  fc.tuple(NOTHING, filler),
  fc.tuple(filler, filler),
);
// What may stand around a name: punctuation, an English possessive, a French elision.
const BEFORE = ['', '(', '"', '« ', "l'", 'd’', '-', '...'];
const AFTER = ['', ',', '.', '!', ')', '"', ' »', "'s", '’s', "'", ':'];
const ACUTE = '́';
// What may follow a letter inside a name: nothing, a period or a hyphen ("A.n-sel").
const INNER_MARKS = ['', '.', '-', '‐'];

/** How one letter is written. */
type Writing = Readonly<{ upper: boolean; accent: boolean; mark: string }>;
const PLAIN_WRITING: Writing = { upper: false, accent: false, mark: '' };

/** One letter in either case, accented or not, followed by a mark or none. */
function written(letter: string, { upper, accent, mark }: Writing) {
  if (letter === ' ') {
    return letter;
  }
  const cased = upper ? letter.toUpperCase() : letter;
  const accented = accent ? `${cased}${ACUTE}`.normalize('NFC') : cased;
  return `${accented}${mark}`;
}

/** `name` written with each letter in either case, some accented, some followed by one of `marks`. */
const disguised = (name: string, marks: readonly string[] = ['']) =>
  fc
    .array(
      fc.record({ upper: fc.boolean(), accent: fc.boolean(), mark: fc.constantFrom(...marks) }),
      { minLength: name.length, maxLength: name.length },
    )
    .map((choices) =>
      Array.from(name, (letter, index) => written(letter, choices[index] ?? PLAIN_WRITING)).join(
        '',
      ),
    );

describe('matchNames', () => {
  it('[DET-03] finds a name whatever its case, accents and punctuation, possessives and elisions included', () => {
    const titles = [
      'ANSEL VARGA scores 40',
      'Ánsel Vargá returns',
      "Ansel-Varga's night",
      'The coach praised Varga’s defense',
      "L'agent d'Ansel Varga confirme",
      'Quiet night for "Varga".',
    ];

    expect(inTitles(titles, [VARGA])).toStrictEqual(titles.map(() => [A]));
  });

  it('[DET-03] folds the accents of the name too, and finds no name that is only part of a word', () => {
    const elio = inTitles(['Elio Marsh signs', 'ÉLIO MARSH signs', 'Elio Marshall signs'], [ELIO]);
    const varga = inTitles(['Vargas and Ansel Vargas'], [VARGA]);

    expect([...elio, ...varga]).toStrictEqual([[A], [A], [], []]);
  });

  it('[DET-03] [CA-DET-02] never finds a short nickname inside another word', () => {
    const titles = ['Clashes in Washington and a Ashgrove crash', 'Ash is back'];

    expect(inTitles(titles, [ASH])).toStrictEqual([[], [A]]);
  });

  it('[DET-03] reads a name alike with or without the punctuation inside it, in the name or in the text', () => {
    const found = [
      ...inTitles(
        ['TJ Marsh scores 40', 'T.J. Marshall scores'],
        [player(A, [plain('T.J. Marsh')])],
      ),
      ...inTitles(
        ['T.J. Marsh scores 40', "L'agent d'A.J. Marsh"],
        [player(A, [plain('TJ Marsh')])],
      ),
      ...inTitles(["L'agent d'A.J. Pell", "A.J.'s night"], [player(A, [plain('AJ')])]),
      ...inTitles(['DArcy Pell scores', 'Darcy Pellman'], [player(A, [plain('D’Arcy Pell')])]),
      ...inTitles(["D'Arcy Pell scores", 'D‘Arcy Pell scores'], [player(A, [plain('DArcy Pell')])]),
      ...inTitles(['JeanLuc Pell', 'Jean Luc Pell'], [player(A, [plain('Jean-Luc Pell')])]),
      // Found by its periods and hyphens deleted alone: its apostrophe and a possessive stay.
      ...inTitles(["D'ArcyPell's return"], [player(A, [plain("D'Arcy-Pell")])]),
      // A soft hyphen, which a feed may carry inside a word.
      ...inTitles(['Var\u{AD}ga scores'], [player(A, [plain('Varga')])]),
    ];

    expect(found).toStrictEqual([
      [A],
      [],
      [A],
      [],
      [A],
      [A],
      [A],
      [],
      [A],
      [A],
      [A],
      [A],
      [A],
      [A],
    ]);
  });

  it('[DET-03] writes plain the letters that keep their mark once decomposed', () => {
    const pairs = [
      ['Søren Varga', 'SOREN VARGA scores'],
      ['Łukas Varga', 'Lukas Varga scores'],
      ['Đuro Varga', 'Duro Varga scores'],
      ['Ælin Varga', 'Aelin Varga scores'],
      ['Œlie Varga', 'Oelie Varga scores'],
      ['Elias Strauß', 'Elias Strauss scores'],
      ['Darı Varga', 'Dari Varga scores'],
      ['Dʼarcy Varga', "D'Arcy Varga scores"],
    ] as const;
    const found = pairs.map(([name, title]) => matchNames([title], [player(A, [plain(name)])]));

    expect(found).toStrictEqual(pairs.map(() => [A]));
  });

  it('[DET-03] finds a name whatever the words, the case, the accents and the punctuation around it and inside it (fast-check)', () => {
    const around = fc.record({
      before: fillers,
      opening: fc.constantFrom(...BEFORE),
      name: disguised('ansel varga', INNER_MARKS),
      closing: fc.constantFrom(...AFTER),
      after: fillers,
    });
    fc.assert(
      fc.property(around, ({ before, opening, name, closing, after }) => {
        const title = `${before} ${opening}${name}${closing} ${after}`;
        expect(matchNames([title], [VARGA])).toStrictEqual([A]);
      }),
    );
  });

  it('[DET-03] [CA-DET-02] never finds a short nickname written inside another word (fast-check)', () => {
    const embedded = fc.record({
      before: fillers,
      sides: SIDES,
      nickname: disguised('ash'),
      after: fillers,
    });
    fc.assert(
      fc.property(embedded, ({ before, sides, nickname, after }) => {
        const [prefix, suffix] = sides;
        const title = `${before} ${prefix}${nickname}${suffix} ${after}`;
        expect(matchNames([title], [ASH])).toStrictEqual([]);
      }),
    );
  });

  it('[DET-03] never joins the end of the title and the start of the excerpt into one name', () => {
    const found = [
      matchNames(['A night for Ansel'], [FULL_NAME]),
      matchNames(['A night for Ansel', 'Varga scores'], [FULL_NAME]),
      matchNames(['A night', 'for Ansel Varga'], [FULL_NAME]),
    ];

    expect(found).toStrictEqual([[], [], [A]]);
  });

  it('[DET-03] never finds a name that holds no word, nor a team name that holds none', () => {
    expect(matchNames(['!!! ... Ash', '...'], [NO_WORD])).toStrictEqual([]);
  });

  it('[DET-04] [CA-DET-03] [CL-DET-29] needs a clue for an ambiguous variant: another variant or the team name, never the location or the abbreviation alone', () => {
    const titles = [
      'Ash leads the way',
      'Ash leads the Comets',
      'Ash and the Redstone Comets',
      'Ash leads Redstone',
      'Ash leads RSC',
      'Ash, or Ansel Varga, leads',
      'Ash leads Cometsville',
      'Ash and the COMETS’ coach',
    ];
    const accented = inTitles(['Ash and the Herons', 'Ash and the Heronsville'], [ACCENTED_TEAM]);

    expect([...inTitles(titles, [AMBIGUOUS_ASH]), ...accented]).toStrictEqual([
      [],
      [A],
      [A],
      [],
      [],
      [A],
      [],
      [A],
      [A],
      [],
    ]);
  });

  it('[DET-04] [CA-DET-03] counts two ambiguous variants of one player as each other’s clue', () => {
    expect(inTitles(['Ash again', 'Ash, the Flash'], [TWO_AMBIGUOUS])).toStrictEqual([[], [A]]);
  });

  it('[DET-04] [CA-DET-39] recognizes every holder of a shared variant, unless a clue of some of them only singles them out', () => {
    const titles = [
      'Dario scores 30',
      'Dario scores 30 for the Comets',
      'Dario Lindqvist scores 30',
      'Dario scores 30 as the Comets beat the Otters',
    ];

    const spelledApart = [
      player(A, [ambiguous('Jean-Luc')], 'Comets'),
      player(B, [plain('Jean Luc')], 'Otters'),
    ];

    expect(inTitles(titles, SHARED)).toStrictEqual([[A, B], [A], [B], [A, B]]);
    expect(inTitles(['Jean-Luc and the Comets'], spelledApart)).toStrictEqual([[A]]);
  });

  it('[DET-04] [DET-05] gives a shared ambiguous variant only to the holders a clue names, and keeps an article in doubt', () => {
    const titles = ['Dario scores 30', 'Dario scores 30 for the Comets'];
    const found = [
      ...inTitles(titles, SHARED_AMBIGUOUS_FOR_A),
      ...inTitles(['Dario scores 30'], SHARED_AMBIGUOUS),
      ...inTitles(['Ash is back'], [PLAIN_AND_AMBIGUOUS]),
      ...inTitles(['Elio is back'], [AMBIGUOUS_AND_PLAIN]),
      ...inTitles(['TJ is back', 'T.J. is back'], [INITIALS_TWICE]),
      ...inTitles(['DArcy is back', 'D’Arcy is back'], [ELISION_TWICE]),
      ...inTitles(['Jean-Luc is back', 'Jean Luc is back'], [HYPHEN_OR_SPACE]),
      ...inTitles(['T.J. is back', 'T. J. is back'], [INITIALS_SPACED]),
    ];

    expect(found).toStrictEqual([[B], [A], [], [A], [A], [], [], [], [], [], [], [], []]);
  });

  it('[DET-04] gives the recognized players in the order they are searched', () => {
    const found = [
      matchNames(['Ansel and Dario'], IN_ORDER),
      matchNames(['Ansel and Dario'], IN_ORDER.toReversed()),
    ];

    expect(found).toStrictEqual([
      [A, B, C],
      [C, B, A],
    ]);
  });
});

describe('isNameCited', () => {
  it('[DET-07] [DET-03] says whether the texts cite one name as whole words, as the matcher folds them', () => {
    const cited = [
      isNameCited(['Ash is back'], 'ASH'),
      isNameCited(['Night', 'Clash in Áshville'], 'Ash'),
      isNameCited(['Night', 'The Áŝh returns'], 'Ash'),
      isNameCited(['Ash'], '!!!'),
      isNameCited(['TJ Marsh'], 'T.J. Marsh'),
      isNameCited(['T.J. Marsh'], 'TJ Marsh'),
    ];

    expect(cited).toStrictEqual([true, false, true, false, true, true]);
  });
});
