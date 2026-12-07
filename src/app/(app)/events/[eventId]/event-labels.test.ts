import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  correctionFieldLabel,
  INDICATION_LABELS,
  INDICATION_ORIGIN_LABELS,
  ORIGIN_LABELS,
  PRECISION_LABELS,
  VENUE_LABELS,
} from './event-labels';

import type { CorrectionEntry } from './queries';

const GLOSSARY_FILE = path.join(import.meta.dirname, '../../../../../docs/engineering/glossary.md');

// A set's heading in glossary section 4.1: "`EventOrigin` — DSN-06".
const SET_HEADING = /^`(?<name>\w+)` — /u;
// The code value of a row of a set's table: "`detected`" of "| détecté | `detected` | Detected |".
const CODE_VALUE = /^`(?<code>[a-z_]+)`$/u;

// Every value of the glossary's EventCorrectionField set.
const CORRECTION_FIELDS: readonly CorrectionEntry['field'][] = [
  'player',
  'event_type',
  'reference_date',
  'description',
  'sources',
  'injury_return',
  'game_stakes',
  'research_confidence',
  'unverified_note',
  'article_detached',
  'event_merged_in',
  'player_added',
  'rescued',
];

/** The sets of glossary section 4.1, each with the UI label of every code value its table lists. */
function glossarySets(): ReadonlyMap<string, ReadonlyMap<string, string>> {
  const text = readFileSync(GLOSSARY_FILE, 'utf8');
  const section = text.slice(text.indexOf('### 4.1'), text.indexOf('### 4.2'));
  const sets = new Map<string, Map<string, string>>();
  let current = new Map<string, string>();
  for (const line of section.split('\n')) {
    const name = SET_HEADING.exec(line)?.groups?.['name'];
    if (name !== undefined) {
      current = new Map<string, string>();
      sets.set(name, current);
    }
    const cells = line.split('|').map((cell) => cell.trim());
    const code = CODE_VALUE.exec(cells[2] ?? '')?.groups?.['code'];
    if (code !== undefined) {
      current.set(code, cells[3] ?? '');
    }
  }
  return sets;
}

const SETS = glossarySets();

/** The labels of `codes` in `labels`, by code. */
function labelsOf(
  labels: Readonly<Record<string, string>>,
  codes: readonly string[],
): Readonly<Record<string, string | undefined>> {
  return Object.fromEntries(codes.map((code) => [code, labels[code]]));
}

/** The glossary's labels of `codes` in the set `name`, by code. */
function glossaryLabels(
  name: string,
  codes: readonly string[],
): Readonly<Record<string, string | undefined>> {
  return Object.fromEntries(codes.map((code) => [code, SETS.get(name)?.get(code)]));
}

describe('event labels', () => {
  it.each([
    { name: 'EventOrigin', labels: ORIGIN_LABELS, codes: Object.keys(ORIGIN_LABELS) },
    { name: 'DatePrecision', labels: PRECISION_LABELS, codes: Object.keys(PRECISION_LABELS) },
    { name: 'InjuryReturn', labels: INDICATION_LABELS, codes: ['yes', 'no', 'unknown'] },
    { name: 'GameStakes', labels: INDICATION_LABELS, codes: ['high', 'normal', 'unknown'] },
    {
      name: 'ContextIndicationOrigin',
      labels: INDICATION_ORIGIN_LABELS,
      codes: Object.keys(INDICATION_ORIGIN_LABELS),
    },
    { name: 'GameVenue', labels: VENUE_LABELS, codes: Object.keys(VENUE_LABELS) },
  ])(
    '[IHM-67] labels each value of $name as glossary section 4.1 does',
    ({ name, labels, codes }) => {
      const shown: Readonly<Record<string, string>> = labels;

      expect(labelsOf(shown, codes)).toStrictEqual(glossaryLabels(name, codes));
    },
  );

  it('[IHM-67] [CL-DSN-15] labels every value of EventCorrectionField as glossary section 4.1 does', () => {
    expect(
      Object.fromEntries(CORRECTION_FIELDS.map((field) => [field, correctionFieldLabel(field)])),
    ).toStrictEqual(Object.fromEntries(SETS.get('EventCorrectionField') ?? []));
  });
});
