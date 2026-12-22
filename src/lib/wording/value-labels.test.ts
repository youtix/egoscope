import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { sentence } from './sentence';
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
// The sets that glossary sections 9.1 and 9.2 list in one table each, by their type name,
// with the headings that open and close their section.
const SECTION_NINE_SETS = [
  ['TaskKey', '### 9.1', '### 9.2'],
  ['IncidentKind', '### 9.2', '### 9.3'],
] as const;
// The key in the first column of a row of a section 9 table: "`purge`", "`quota_reached`".
const KEY_CELL = /^`(?<key>[a-z_-]+)`$/u;
// What follows the name of the two quota incidents: "Quota reached — {service function}".
const SERVICE_FUNCTION = ' — {service function}';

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

/** The text of `glossary` from the heading `start` to the heading `end`; none when one is missing. */
function sectionText(glossary: string, start: string, end: string): string {
  const from = glossary.indexOf(start);
  const to = glossary.indexOf(end);
  return from === -1 || to === -1 ? '' : glossary.slice(from, to);
}

/**
 * The keys of the table of a section of glossary section 9, each with its English name, in
 * the order of the table; a quota incident's name stops before " — {service function}".
 */
function sectionNames(section: string): ReadonlyMap<string, string> {
  const names = new Map<string, string>();
  for (const line of section.split('\n')) {
    const cells = line.split('|').map((cell) => cell.trim());
    const key = KEY_CELL.exec(cells[1] ?? '')?.groups?.['key'];
    if (key !== undefined) {
      names.set(key, (cells[2] ?? '').replace(SERVICE_FUNCTION, ''));
    }
  }
  return names;
}

/**
 * The sets of section 4.1 of a glossary text that are not state sets (not named
 * `…Status`), each with the UI label of every value it shows, in the order of its table,
 * then the sets of sections 9.1 and 9.2, each key with its English name; a set that shows
 * no value is left out.
 */
function glossaryValueSets(glossary: string): SetsByName {
  const section = sectionText(glossary, '### 4.1', '### 4.2');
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
  for (const [name, start, end] of SECTION_NINE_SETS) {
    const names = sectionNames(sectionText(glossary, start, end));
    sets.set(name, new Map(names));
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

/** A glossary text of sections 9.1 and 9.2 whose 9.2 table has the given rows, after a 4.1 one. */
function madeUpSectionNine(...incidentRows: readonly string[]): string {
  return [
    madeUpGlossary(...ORIGIN_ROWS),
    '### 9.1 Scheduled tasks',
    '| Key (module map) | English name | French (TRV-25) |',
    '| ---------------- | ------------ | --------------- |',
    '| `purge` | Data purge | purge des données |',
    '### 9.2 Incident kinds',
    '| Key | English name | French |',
    '| --- | ------------ | ------ |',
    ...incidentRows,
    '| French | Code value | Message part |',
    '| quota atteint | `limit_reached` | quota reached |',
    '### 9.3 Parameters',
  ].join('\n');
}

const INCIDENT_ROWS = [
  '| `quota_reached` | Quota reached — {service function} | « quota atteint » |',
  '| `backup_failed` | Backup failed | sauvegarde en échec |',
] as const;

const SECTION_NINE_TABLE = {
  TaskKey: [['purge', 'Data purge']],
  IncidentKind: [
    ['quota_reached', 'Quota reached'],
    ['backup_failed', 'Backup failed'],
  ],
} as const satisfies LabelTable;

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

  it('[SEN-33] [SEN-25] [SEN-46] labels the exits of a tally, the reasons a profile confidence steps down and the coverage warnings of a profile', () => {
    expect([
      valueLabel('TallyExitReason', 'replaced_at_import'),
      valueLabel('TallyExitReason', 'no_longer_derived'),
      valueLabel('ConfidenceStepDownReason', 'high_dispersion'),
      valueLabel('ConfidenceStepDownReason', 'fragile_verdict'),
      valueLabel('CoverageWarningKind', 'type_not_covered'),
      valueLabel('CoverageWarningKind', 'incomplete_profile'),
    ]).toStrictEqual([
      'Replaced at import',
      'No longer derived from the calendar',
      'Cases disagree',
      'Fragile verdict',
      'Type not covered by the backtest',
      'Incomplete profile',
    ]);
  });

  it('[VUE-08] [TRV-26] gives every value that glossary sections 4.1, 9.1 and 9.2 show in each of their sets its label, and no other value one', () => {
    expect(setsOutOfStep(VALUE_LABELS, GLOSSARY_TEXT)).toStrictEqual([]);
  });

  it('[VUE-08] [TRV-26] holds only sets of glossary sections 4.1, 9.1 and 9.2, and none that states.ts reads', () => {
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

  it('[SUI-27] writes each assessment inside a text as its glossary 4.1 label with its first letter in lower case', () => {
    const labels = [...(glossaryValueSets(GLOSSARY_TEXT).get('RowAssessment') ?? [])].map(
      ([, text]) => text.charAt(0).toLowerCase() + text.slice(1),
    );

    expect(labels).toStrictEqual([
      sentence('tracking.confirmedAssessment'),
      sentence('tracking.confirmedWeakerAssessment'),
      sentence('tracking.refutedAssessment'),
      sentence('tracking.undecidedAssessment'),
    ]);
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

    it('[VUE-08] leaves out a set that shows no value, and reads no other set beyond section 4.1 than those of 9.1 and 9.2', () => {
      const glossary = [
        madeUpGlossary('| exploration | `exploration` | — |'),
        '`LaterSet` — TAX-01',
        '| tard | `later` | Later |',
      ].join('\n');

      expect(glossaryValueSets(glossary)).toStrictEqual(new Map());
    });

    it('[TRV-26] reads the table of section 9.1 as `TaskKey` and that of 9.2 as `IncidentKind`, a quota name without its service', () => {
      const glossary = madeUpSectionNine(...INCIDENT_ROWS);

      expect(glossaryValueSets(glossary)).toStrictEqual(
        tableSets({ ...ORIGIN_TABLE, ...SECTION_NINE_TABLE }),
      );
      expect(setsOutOfStep(SECTION_NINE_TABLE, glossary)).toStrictEqual([]);
    });

    it('[TRV-26] finds an incident kind whose name the glossary changed in section 9.2', () => {
      const glossary = madeUpSectionNine(
        INCIDENT_ROWS[0],
        '| `backup_failed` | Backup failure | sauvegarde en échec |',
      );

      expect(setsOutOfStep(SECTION_NINE_TABLE, glossary)).toStrictEqual(['IncidentKind']);
    });
  });
});
