import { describe, expect, it } from 'vitest';

import {
  checklistFieldName,
  parseConfirmedPoints,
  parseModifiedSheet,
  parseProposalSheet,
  parseSwitchedOffCriterion,
  sheetFieldNames,
  sheetPrefix,
} from './sheet-form-data';

import type { CoverageThreshold, ValidationChecklist } from '@/lib/taxonomy';

// The points of a research type, as `checklistFor` gives them, the press form of the dating point.
const RESEARCH_POINTS: ValidationChecklist = [
  'public_fact',
  'yes_or_no_criteria',
  'single_type',
  'player_by_name',
  'independent_of_measured_game',
  'dating_press',
  'difficulty_given',
  'no_real_person',
];

/** A form's data holding `entries`, as a browser sends them. */
function formOf(entries: Readonly<Record<string, string>>): FormData {
  const formData = new FormData();
  for (const [name, value] of Object.entries(entries)) {
    formData.append(name, value);
  }
  return formData;
}

// Every field of a sheet filled, as the owner types them in a form of one sheet.
const FULL_FORM = {
  name: 'Trade request',
  definition: 'The player asks his team to trade him.',
  inclusionCriteria: 'A request reported by a dated press source.',
  exclusionCriteria: 'Rumors without a named source.',
  datingRule: 'The date of the first article.',
  knownInAdvance: 'on',
  genericExample: 'A guard asks to be traded before the deadline.',
  documentationDifficulty: 'medium',
  cautionNotes: 'Denials follow quickly.',
  isIntimateSubject: 'on',
  coverageThresholdOutlets: '3',
  coverageThresholdDays: '2',
  switchedOffCriterion: 'injury_return',
};

// The sheet of a validated type that FULL_FORM writes: without the criterion, which
// `setSwitchedOffCriterion` changes.
const FULL_MODIFIED_SHEET = {
  name: 'Trade request',
  definition: 'The player asks his team to trade him.',
  inclusionCriteria: 'A request reported by a dated press source.',
  exclusionCriteria: 'Rumors without a named source.',
  datingRule: 'The date of the first article.',
  knownInAdvance: true,
  genericExample: 'A guard asks to be traded before the deadline.',
  documentationDifficulty: 'medium',
  cautionNotes: 'Denials follow quickly.',
  isIntimateSubject: true,
  coverageThreshold: { outlets: 3, days: 2 },
};

/** The texts of the two threshold fields that a form sends, either left out. */
type SentThreshold = Readonly<{ outlets?: string; days?: string }>;

// Thresholds as a form sends them, and the threshold each one reads as.
const THRESHOLD_CASES: [string, SentThreshold, CoverageThreshold][] = [
  ['one field blank', { outlets: '3', days: ' ' }, { outlets: 3, days: NaN }],
  ['the outlets field absent', { days: '2' }, { outlets: NaN, days: 2 }],
  ['a decimal', { outlets: '3.5', days: '2' }, { outlets: NaN, days: 2 }],
  ['an exponent', { outlets: '1e1', days: '2' }, { outlets: NaN, days: 2 }],
  ['a sign', { outlets: '4', days: '-2' }, { outlets: 4, days: NaN }],
  ['spaces around digits', { outlets: ' 04 ', days: '7\n' }, { outlets: 4, days: 7 }],
];

describe('the names of the fields of a sheet', () => {
  it('[TAX-01] names the thirteen fields of a form of one sheet by the fields themselves', () => {
    expect(sheetFieldNames('')).toStrictEqual({
      name: 'name',
      definition: 'definition',
      inclusionCriteria: 'inclusionCriteria',
      exclusionCriteria: 'exclusionCriteria',
      datingRule: 'datingRule',
      knownInAdvance: 'knownInAdvance',
      genericExample: 'genericExample',
      documentationDifficulty: 'documentationDifficulty',
      cautionNotes: 'cautionNotes',
      isIntimateSubject: 'isIntimateSubject',
      coverageThresholdOutlets: 'coverageThresholdOutlets',
      coverageThresholdDays: 'coverageThresholdDays',
      switchedOffCriterion: 'switchedOffCriterion',
    });
  });

  it('[TAX-01] prefixes each name with the position of its sheet in a form of several', () => {
    const names = sheetFieldNames(sheetPrefix(1));

    expect(sheetPrefix(1)).toBe('sheet-1-');
    expect(Object.values(names)).toStrictEqual([
      'sheet-1-name',
      'sheet-1-definition',
      'sheet-1-inclusionCriteria',
      'sheet-1-exclusionCriteria',
      'sheet-1-datingRule',
      'sheet-1-knownInAdvance',
      'sheet-1-genericExample',
      'sheet-1-documentationDifficulty',
      'sheet-1-cautionNotes',
      'sheet-1-isIntimateSubject',
      'sheet-1-coverageThresholdOutlets',
      'sheet-1-coverageThresholdDays',
      'sheet-1-switchedOffCriterion',
    ]);
  });

  it('[TAX-12] names the box of each checklist point under the prefix of its sheet', () => {
    expect(checklistFieldName('dating_press', sheetPrefix(0))).toBe(
      'sheet-0-confirmed-dating_press',
    );
    expect(checklistFieldName('public_fact', '')).toBe('confirmed-public_fact');
  });
});

describe('parseProposalSheet', () => {
  it('[TAX-01] [CL-TAX-14] [CL-TAX-17] reads every field of a filled form as the owner typed it', () => {
    expect(parseProposalSheet(formOf(FULL_FORM), '')).toStrictEqual({
      ok: true,
      value: { ...FULL_MODIFIED_SHEET, switchedOffCriterion: 'injury_return' },
    });
  });

  it('[TAX-01] reads an empty form as an empty name and two unchecked marks, which the operation judges', () => {
    expect(parseProposalSheet(new FormData(), '')).toStrictEqual({
      ok: true,
      value: { name: '', knownInAdvance: false, isIntimateSubject: false },
    });
  });

  it('[TAX-01] keeps blank texts as sent, leaves out empty choices and an empty threshold', () => {
    const blank = formOf({
      name: '  ',
      definition: '',
      inclusionCriteria: ' ',
      exclusionCriteria: '\n',
      datingRule: '',
      genericExample: '',
      cautionNotes: ' ',
      documentationDifficulty: '',
      switchedOffCriterion: '',
      coverageThresholdOutlets: ' ',
      coverageThresholdDays: '',
    });

    expect(parseProposalSheet(blank, '')).toStrictEqual({
      ok: true,
      value: {
        name: '  ',
        definition: '',
        inclusionCriteria: ' ',
        exclusionCriteria: '\n',
        datingRule: '',
        knownInAdvance: false,
        genericExample: '',
        cautionNotes: ' ',
        isIntimateSubject: false,
      },
    });
  });

  it('[TAX-01] takes a mark as checked only when its box sends "on", and a file as no text', () => {
    const formData = formOf({ knownInAdvance: 'true', isIntimateSubject: 'on' });
    formData.append('name', new Blob(['Trade request']));

    expect(parseProposalSheet(formData, '')).toStrictEqual({
      ok: true,
      value: { name: '', knownInAdvance: false, isIntimateSubject: true },
    });
  });

  it.each(THRESHOLD_CASES)(
    '[CL-TAX-14] reads a threshold with %s as the numbers its digits write, NaN for any other text',
    (_case, sent, threshold) => {
      const formData = formOf({
        name: 'Media storm',
        ...(sent.outlets !== undefined && { coverageThresholdOutlets: sent.outlets }),
        ...(sent.days !== undefined && { coverageThresholdDays: sent.days }),
      });

      expect(parseProposalSheet(formData, '')).toStrictEqual({
        ok: true,
        value: {
          name: 'Media storm',
          knownInAdvance: false,
          isIntimateSubject: false,
          coverageThreshold: threshold,
        },
      });
    },
  );

  it('[TAX-01] [CL-TAX-17] refuses a forged difficulty or criterion as an unknown choice naming each', () => {
    expect(
      parseProposalSheet(formOf({ ...FULL_FORM, documentationDifficulty: 'trivial' }), ''),
    ).toStrictEqual({
      ok: false,
      error: { kind: 'unknown_choice', fields: ['documentationDifficulty'] },
    });
    expect(
      parseProposalSheet(formOf({ ...FULL_FORM, switchedOffCriterion: 'manual' }), ''),
    ).toStrictEqual({
      ok: false,
      error: { kind: 'unknown_choice', fields: ['switchedOffCriterion'] },
    });
    expect(
      parseProposalSheet(
        formOf({ ...FULL_FORM, documentationDifficulty: 'Easy', switchedOffCriterion: 'x' }),
        '',
      ),
    ).toStrictEqual({
      ok: false,
      error: {
        kind: 'unknown_choice',
        fields: ['documentationDifficulty', 'switchedOffCriterion'],
      },
    });
  });

  it('[TAX-01] parses two sheets of one form apart, each under its own prefix', () => {
    const formData = formOf({
      'sheet-0-name': 'Trade request, public',
      'sheet-0-documentationDifficulty': 'easy',
      'sheet-0-coverageThresholdOutlets': '3',
      'sheet-0-coverageThresholdDays': '2',
      'sheet-0-confirmed-public_fact': 'on',
      'sheet-1-name': 'Trade request, reported',
      'sheet-1-isIntimateSubject': 'on',
      'sheet-1-switchedOffCriterion': 'unusual_stakes',
    });

    expect([
      parseProposalSheet(formData, sheetPrefix(0)),
      parseProposalSheet(formData, sheetPrefix(1)),
    ]).toStrictEqual([
      {
        ok: true,
        value: {
          name: 'Trade request, public',
          knownInAdvance: false,
          documentationDifficulty: 'easy',
          isIntimateSubject: false,
          coverageThreshold: { outlets: 3, days: 2 },
        },
      },
      {
        ok: true,
        value: {
          name: 'Trade request, reported',
          knownInAdvance: false,
          isIntimateSubject: true,
          switchedOffCriterion: 'unusual_stakes',
        },
      },
    ]);
  });
});

describe('parseModifiedSheet', () => {
  it('[TAX-21] [CL-TAX-17] reads the sheet without the criterion, even when the form sends one', () => {
    expect(parseModifiedSheet(formOf(FULL_FORM), '')).toStrictEqual({
      ok: true,
      value: FULL_MODIFIED_SHEET,
    });
    expect(
      parseModifiedSheet(formOf({ ...FULL_FORM, switchedOffCriterion: 'forged' }), ''),
    ).toStrictEqual({ ok: true, value: FULL_MODIFIED_SHEET });
  });

  it('[TAX-21] refuses a forged difficulty as an unknown choice', () => {
    expect(
      parseModifiedSheet(formOf({ name: 'Trade request', documentationDifficulty: 'x' }), ''),
    ).toStrictEqual({
      ok: false,
      error: { kind: 'unknown_choice', fields: ['documentationDifficulty'] },
    });
  });
});

describe('parseSwitchedOffCriterion', () => {
  it('[CL-TAX-17] reads no criterion, a switchable one, or refuses a forged one', () => {
    expect(parseSwitchedOffCriterion(formOf({ switchedOffCriterion: '' }), '')).toStrictEqual({
      ok: true,
      value: null,
    });
    expect(parseSwitchedOffCriterion(new FormData(), '')).toStrictEqual({ ok: true, value: null });
    expect(
      parseSwitchedOffCriterion(
        formOf({ 'sheet-0-switchedOffCriterion': 'injury_return' }),
        'sheet-0-',
      ),
    ).toStrictEqual({ ok: true, value: 'injury_return' });
    expect(parseSwitchedOffCriterion(formOf({ switchedOffCriterion: 'injury' }), '')).toStrictEqual(
      {
        ok: false,
        error: { kind: 'unknown_choice', fields: ['switchedOffCriterion'] },
      },
    );
  });
});

describe('parseConfirmedPoints', () => {
  it('[TAX-12] gives the checked points in the order of the type, without the unchecked ones', () => {
    const formData = formOf({
      'confirmed-no_real_person': 'on',
      'confirmed-public_fact': 'on',
      'confirmed-dating_press': 'on',
      'confirmed-single_type': '',
    });

    expect(parseConfirmedPoints(formData, RESEARCH_POINTS, '')).toStrictEqual([
      'public_fact',
      'dating_press',
      'no_real_person',
    ]);
  });

  it('[TAX-12] [CL-TAX-20] ignores a point that the type does not hold, whatever the form sends', () => {
    const formData = formOf({
      'sheet-1-confirmed-dating_schedule': 'on',
      'sheet-1-confirmed-player_by_name': 'on',
      'confirmed-public_fact': 'on',
    });

    expect(parseConfirmedPoints(formData, RESEARCH_POINTS, sheetPrefix(1))).toStrictEqual([
      'player_by_name',
    ]);
  });
});
