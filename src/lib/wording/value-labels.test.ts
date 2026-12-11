import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { fill } from './template';
import { VALUE_LABELS, valueLabel } from './value-labels';

const GLOSSARY_TEXT = readFileSync(
  path.join(import.meta.dirname, '../../../docs/engineering/glossary.md'),
  'utf8',
);

// A set's heading in glossary section 4.1: "`EventTypeOrigin` — TAX-15".
const SET_HEADING = /^`(?<name>\w+)` — /u;
// The code value of a row of a set's table: "`scoping`" of "| cadrage | `scoping` | Scoping |".
const CODE_VALUE = /^`(?<code>[a-z_]+)`$/u;
// The name that opens a placeholder, well formed or not: `k` of `{k|case}` too.
const PLACEHOLDER_NAME = /\{(?<name>[A-Za-z]+)/gu;
// A written count that takes the plural, given to every placeholder.
const WRITTEN_VALUE = '2';
const BRACE = /[{}]/u;
// The sets named so are the state sets, which `states.ts` reads.
const STATE_SET_SUFFIX = 'Status';

type SetsByName = ReadonlyMap<string, ReadonlyMap<string, string>>;
type LabelTable = Readonly<Record<string, readonly (readonly [string, string])[]>>;

/** `template` filled with a value for each placeholder that it names. */
function filled(template: string): string {
  const names = Array.from(
    template.matchAll(PLACEHOLDER_NAME),
    (match) => match.groups?.['name'] ?? '',
  );
  return fill(template, [Object.fromEntries(names.map((name) => [name, WRITTEN_VALUE]))]);
}

/**
 * The value that a row of a set's table shows, with its UI label, if it shows one: a UI
 * label of "—", or a note in parentheses, is none.
 */
function shownValue(line: string): readonly [string, string] | undefined {
  const cells = line.split('|').map((cell) => cell.trim());
  const code = CODE_VALUE.exec(cells[2] ?? '')?.groups?.['code'];
  const uiLabel = cells[3] ?? '';
  const isShown = code !== undefined && uiLabel !== '—' && !uiLabel.startsWith('(');
  return isShown ? [code, uiLabel] : undefined;
}

/**
 * The sets of section 4.1 of a glossary text that are not state sets (not named
 * `…Status`), each with the UI label of every value it shows, in the order of its table;
 * a set that shows no value is left out.
 */
function glossaryValueSets(glossary: string): SetsByName {
  const section = glossary.slice(glossary.indexOf('### 4.1'), glossary.indexOf('### 4.2'));
  const sets = new Map<string, Map<string, string>>();
  let current: Map<string, string> | undefined;
  for (const line of section.split('\n')) {
    const name = SET_HEADING.exec(line)?.groups?.['name'];
    if (name !== undefined) {
      current = new Map<string, string>();
      sets.set(name, current);
    }
    const value = shownValue(line);
    if (current !== undefined && value !== undefined) {
      current.set(...value);
    }
  }
  return new Map(
    [...sets].filter(([name, values]) => !name.endsWith(STATE_SET_SUFFIX) && values.size > 0),
  );
}

/** A table of value sets, in the shape of the glossary reading. */
function tableSets(table: LabelTable): SetsByName {
  return new Map(Object.entries(table).map(([name, values]) => [name, new Map(values)]));
}

/**
 * The sets of a table that a glossary text does not hold as the table does: a set that
 * section 4.1 does not have, or that has other values, in another order, or other labels.
 */
function setsOutOfStep(table: LabelTable, glossary: string): readonly string[] {
  const read = glossaryValueSets(glossary);
  return [...tableSets(table)]
    .filter(
      ([name, values]) =>
        !read.has(name) ||
        JSON.stringify([...(read.get(name) ?? [])]) !== JSON.stringify([...values]),
    )
    .map(([name]) => name);
}

/** A glossary text of section 4.1 whose `EventTypeOrigin` table has the given rows. */
function madeUpGlossary(...rows: readonly string[]): string {
  return [
    '### 4.1 Sets by domain',
    '`EventTypeOrigin` — TAX-15',
    '| French | Code value | UI label |',
    '| ------ | ---------- | -------- |',
    ...rows,
    '### 4.2 Near-synonyms',
  ].join('\n');
}

const ORIGIN_ROWS = [
  '| cadrage | `scoping` | Scoping |',
  '| exploration | `exploration` | Exploration |',
  '| détection | `detection` | Detection |',
] as const;

const ORIGIN_TABLE = {
  EventTypeOrigin: [
    ['scoping', 'Scoping'],
    ['exploration', 'Exploration'],
    ['detection', 'Detection'],
  ],
} as const satisfies LabelTable;

describe('value labels', () => {
  it('[VUE-08] [TAX-15] labels each origin of an event type with its English rendering', () => {
    expect(
      (['scoping', 'exploration', 'detection'] as const).map((origin) =>
        valueLabel('EventTypeOrigin', origin),
      ),
    ).toStrictEqual(['Scoping', 'Exploration', 'Detection']);
  });

  it('[TRV-41] [TRV-43] labels each category and each level of the journal as glossary section 4.1 does', () => {
    expect(VALUE_LABELS.JournalEntryCategory.map(([, label]) => label)).toStrictEqual([
      'Task',
      'Recalculation',
      'Service failure',
      'Incident',
      'Your action',
      'Import refused',
      'Parameter change',
      'Login refused',
      'Login locked',
      'Telegram message',
      'Refused trigger',
    ]);
    expect(VALUE_LABELS.JournalLevel.map(([, label]) => label)).toStrictEqual([
      'Info',
      'Warning',
      'Incident',
    ]);
    expect([
      valueLabel('JournalEntryCategory', 'user_action'),
      valueLabel('JournalLevel', 'warning'),
    ]).toStrictEqual(['Your action', 'Warning']);
    const glossarySets = glossaryValueSets(GLOSSARY_TEXT);
    expect([...(glossarySets.get('JournalEntryCategory') ?? [])]).toStrictEqual(
      VALUE_LABELS.JournalEntryCategory.map((pair) => [...pair]),
    );
    expect([...(glossarySets.get('JournalLevel') ?? [])]).toStrictEqual(
      VALUE_LABELS.JournalLevel.map((pair) => [...pair]),
    );
  });

  it('[VUE-08] gives every value that glossary section 4.1 shows in each of its sets its UI label, and no other value one', () => {
    expect(setsOutOfStep(VALUE_LABELS, GLOSSARY_TEXT)).toStrictEqual([]);
  });

  it('[VUE-08] holds only sets of glossary section 4.1, and none that states.ts reads', () => {
    const sets = Object.keys(VALUE_LABELS);

    expect(sets.filter((name) => !glossaryValueSets(GLOSSARY_TEXT).has(name))).toStrictEqual([]);
    expect(sets.filter((name) => name.endsWith(STATE_SET_SUFFIX))).toStrictEqual([]);
  });

  it('[VUE-08] never gives two values of one set the same label', () => {
    const shared = [...tableSets(VALUE_LABELS)].filter(
      ([, values]) => new Set(values.values()).size !== values.size,
    );

    expect(shared).toStrictEqual([]);
  });

  it('[VUE-08] fills every placeholder of every label, and leaves no brace to reach a screen', () => {
    const labels = Object.values(VALUE_LABELS).flatMap((values) => values.map(([, text]) => text));

    expect(labels.map((text) => filled(text)).filter((text) => BRACE.test(text))).toStrictEqual([]);
  });

  it('[VUE-08] has no label for a value that the glossary never shows', () => {
    // @ts-expect-error: the glossary shows no origin called `unknown`
    expect(() => valueLabel('EventTypeOrigin', 'unknown')).toThrow(
      'The value EventTypeOrigin unknown has no label.',
    );
  });

  describe('the reading of the glossary', () => {
    it('[VUE-08] reads each value of a set, in the order of its table, with its UI label', () => {
      const glossary = madeUpGlossary(...ORIGIN_ROWS);

      expect(glossaryValueSets(glossary)).toStrictEqual(tableSets(ORIGIN_TABLE));
      expect(setsOutOfStep(ORIGIN_TABLE, glossary)).toStrictEqual([]);
    });

    it('[VUE-08] finds a set whose label the glossary changed', () => {
      const glossary = madeUpGlossary(
        '| cadrage | `scoping` | Framing |',
        ORIGIN_ROWS[1],
        ORIGIN_ROWS[2],
      );

      expect(setsOutOfStep(ORIGIN_TABLE, glossary)).toStrictEqual(['EventTypeOrigin']);
    });

    it('[VUE-08] finds a set that the glossary gave another value, or the same values in another order', () => {
      const added = madeUpGlossary(...ORIGIN_ROWS, '| veille | `watch` | Watch |');
      const reordered = madeUpGlossary(ORIGIN_ROWS[1], ORIGIN_ROWS[0], ORIGIN_ROWS[2]);

      expect(setsOutOfStep(ORIGIN_TABLE, added)).toStrictEqual(['EventTypeOrigin']);
      expect(setsOutOfStep(ORIGIN_TABLE, reordered)).toStrictEqual(['EventTypeOrigin']);
    });

    it('[VUE-08] finds a set that section 4.1 does not have, even an empty one, and a state set that the reading leaves to states.ts', () => {
      const glossary = madeUpGlossary(
        ...ORIGIN_ROWS,
        '`PlayerStatus` — JOU-15',
        '| actif | `active` | Active |',
      );

      expect(
        setsOutOfStep({ Unknown: [['a', 'A']], Missing: [], ...ORIGIN_TABLE }, glossary),
      ).toStrictEqual(['Unknown', 'Missing']);
      expect(setsOutOfStep({ PlayerStatus: [['active', 'Active']] }, glossary)).toStrictEqual([
        'PlayerStatus',
      ]);
    });

    it('[VUE-08] reads a value whose UI label is "—" or a note in parentheses as shown by no one', () => {
      const glossary = madeUpGlossary(
        ORIGIN_ROWS[0],
        '| exploration | `exploration` | — |',
        "| détection | `detection` | (the mark's label) |",
      );

      expect(glossaryValueSets(glossary)).toStrictEqual(
        new Map([['EventTypeOrigin', new Map([['scoping', 'Scoping']])]]),
      );
      expect(setsOutOfStep(ORIGIN_TABLE, glossary)).toStrictEqual(['EventTypeOrigin']);
    });

    it('[VUE-08] leaves out a set that shows no value, and reads no set beyond section 4.1', () => {
      const glossary = [
        madeUpGlossary('| exploration | `exploration` | — |'),
        '`LaterSet` — TAX-01',
        '| tard | `later` | Later |',
      ].join('\n');

      expect(glossaryValueSets(glossary)).toStrictEqual(new Map());
    });
  });
});
