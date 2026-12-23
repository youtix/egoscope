import { describe, expect, it } from 'vitest';

import { changedElsewhere } from '@/lib/result';

import { locatedRefusal, refusedState, shownOriginal } from './split-refusals';

import type { EventTypeRow } from '@/lib/taxonomy';

// The type as another device left it: validated, at its fourth row version.
const ROW: EventTypeRow = {
  id: 'public-feud',
  status: 'validated',
  origin: 'scoping',
  createdAt: new Date(Date.UTC(2026, 9, 1, 9)),
  name: 'Public feud',
  definition: 'A public dispute between the player and a named person.',
  inclusionCriteria: 'The player names the person in public.',
  exclusionCriteria: 'A private message that the press reports.',
  datingRule: 'The day of the first article.',
  knownInAdvance: false,
  calendarDerivation: null,
  genericExample: 'A player answers a columnist after a game.',
  documentationDifficulty: 'medium',
  cautionNotes: null,
  isIntimateSubject: false,
  coverageThresholdOutlets: null,
  coverageThresholdDays: null,
  switchedOffCriterion: null,
  currentVersionNumber: 2,
  rejectionReason: null,
  rejectionComment: null,
  withdrawalReasonKind: null,
  withdrawalReason: null,
  mergedIntoTypeId: null,
  splitFromTypeId: null,
  noFitReason: null,
  rowVersion: 4,
};
const sheetRefused = (n: number) =>
  `Sheet ${String(n)} cannot be validated yet: put right what is listed below.`;
const UNAVAILABLE = 'The app cannot split this type right now: try again in a few minutes.';

describe('the refusals of a split, as its form shows them', () => {
  it('[CL-IHM-18] shows the original as it now stands, with the version that the next attempt sends', () => {
    expect(refusedState(changedElsewhere(ROW))).toStrictEqual({
      status: 'changed_elsewhere',
      message:
        'This changed on another device or in a scheduled task. Your input is kept below: compare it with the current version, then save again.',
      current: {
        version: 4,
        name: 'Public feud',
        definition: 'A public dispute between the player and a named person.',
      },
    });
    expect(shownOriginal({ ...ROW, definition: null })).toStrictEqual({
      version: 4,
      name: 'Public feud',
      definition: null,
    });
  });

  it('[TAX-29] [TAX-01] names a refused sheet by its position, with the errors on its own fields', () => {
    expect(
      refusedState({
        kind: 'invalid_sheet',
        sheetIndex: 1,
        prefix: 'sheet-4-',
        refusal: { kind: 'invalid_fields', fields: { name: 'required' } },
      }),
    ).toStrictEqual({
      status: 'failed',
      message: sheetRefused(2),
      errors: { 'sheet-4-name': 'Enter a name for the type.' },
    });
    expect(
      refusedState({
        kind: 'invalid_sheet',
        sheetIndex: 2,
        prefix: 'sheet-2-',
        refusal: { kind: 'incomplete_sheet', missing: ['datingRule'] },
      }),
    ).toStrictEqual({
      status: 'failed',
      message: sheetRefused(3),
      errors: { 'sheet-2-datingRule': 'Dating rule is needed for a validated type: fill it in.' },
    });
  });

  it('[TAX-29] gives a sheet that the act refused the prefix at its position among those sent', () => {
    const refusal = { kind: 'unconfirmed_points', unconfirmed: ['no_real_person'] } as const;

    expect(
      locatedRefusal({ kind: 'invalid_sheet', sheetIndex: 1, refusal }, ['sheet-0-', 'sheet-3-']),
    ).toStrictEqual({ kind: 'invalid_sheet', sheetIndex: 1, prefix: 'sheet-3-', refusal });
    expect(
      locatedRefusal({ kind: 'invalid_sheet', sheetIndex: 2, refusal }, ['sheet-0-', 'sheet-3-']),
    ).toStrictEqual({ kind: 'invalid_sheet', sheetIndex: 2, prefix: 'sheet-2-', refusal });
    expect(locatedRefusal({ kind: 'too_few_sheets' }, ['sheet-0-'])).toStrictEqual({
      kind: 'too_few_sheets',
    });
  });

  it('[TAX-12] [TAX-29] names the unconfirmed point of a sheet on its box', () => {
    expect(
      refusedState({
        kind: 'invalid_sheet',
        sheetIndex: 0,
        prefix: 'sheet-0-',
        refusal: { kind: 'unconfirmed_points', unconfirmed: ['no_real_person'] },
      }),
    ).toStrictEqual({
      status: 'failed',
      message: sheetRefused(1),
      errors: {
        'sheet-0-confirmed-no_real_person':
          'Confirm this point before you go on: The example names no real person.',
      },
    });
  });

  it('[CL-TAX-14] gives the coverage threshold of a sheet its bounds, and a forged choice its field', () => {
    expect(
      refusedState({
        kind: 'invalid_sheet',
        sheetIndex: 1,
        prefix: 'sheet-1-',
        refusal: { kind: 'invalid_fields', fields: { coverageThreshold: 'out_of_range' } },
      }),
    ).toStrictEqual({
      status: 'failed',
      message: sheetRefused(2),
      errors: {
        'sheet-1-coverageThresholdOutlets':
          'Give the coverage threshold in whole numbers, 2 to 10 outlets within 1 to 7 days, or leave both empty.',
      },
    });
    expect(
      refusedState({
        kind: 'invalid_sheet',
        sheetIndex: 0,
        prefix: 'sheet-0-',
        refusal: { kind: 'unknown_choice', fields: ['documentationDifficulty'] },
      }),
    ).toStrictEqual({
      status: 'failed',
      message: sheetRefused(1),
      errors: { 'sheet-0-documentationDifficulty': 'Choose one of the values in the list.' },
    });
  });

  it.each([
    [{ kind: 'too_few_sheets' }, 'Write at least two sheets: a split gives two new types or more.'],
    [
      { kind: 'not_validated', status: 'withdrawn' },
      'Withdrawn type: only a validated type can be split.',
    ],
    [
      { kind: 'not_validated', status: 'proposed' },
      'Proposed type: only a validated type can be split.',
    ],
    [
      { kind: 'calendar_derived' },
      'This type is derived from the calendar, and such a type takes part in no split.',
    ],
    [
      { kind: 'no_longer_exists' },
      'This type no longer exists: open the types list to choose another.',
    ],
    [{ kind: 'database-not-configured' }, UNAVAILABLE],
    [{ kind: 'unavailable' }, UNAVAILABLE],
  ] as const)(
    '[TAX-29] [CL-TAX-20] [CL-IHM-19] says what is wrong with the act, %o, on the whole form',
    (refusal, message) => {
      expect(refusedState(refusal)).toStrictEqual({ status: 'failed', message, errors: {} });
    },
  );
});
