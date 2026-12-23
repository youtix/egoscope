import { describe, expect, expectTypeOf, it } from 'vitest';

import { invalidSheetErrors, sheetRefusalErrors } from './sheet-errors';

import type { SheetRefusal } from './sheet-errors';
import type {
  CoverageThresholdBounds,
  MergeRefusal,
  ModificationFieldErrors,
  ModificationRefusal,
  ProposalEditRefusal,
  ReactivationRefusal,
  SplitSheetRefusal,
  ValidationRefusal,
} from '@/lib/taxonomy';

// The bounds of CL-TAX-14: 2 to 10 outlets within 1 to 7 days.
const BOUNDS: CoverageThresholdBounds = { minOutlets: 2, maxOutlets: 10, minDays: 1, maxDays: 7 };
// Other bounds, which the sentence writes as given, a count of thousands with its comma.
const OTHER_BOUNDS: CoverageThresholdBounds = {
  minOutlets: 3,
  maxOutlets: 1200,
  minDays: 2,
  maxDays: 9,
};
const ONE_SHEET = { prefix: '', bounds: BOUNDS };

const NAME_REQUIRED = 'Enter a name for the type.';
const THRESHOLD_OUT_OF_RANGE =
  'Give the coverage threshold in whole numbers, 2 to 10 outlets within 1 to 7 days, or leave both empty.';

/** The errors that `refusal` gives the fields of a form of one sheet. */
const errorsOf = (refusal: SheetRefusal): Readonly<Record<string, string>> =>
  sheetRefusalErrors(refusal, ONE_SHEET);

describe('sheetRefusalErrors', () => {
  it('[TAX-01] asks for a name when the name is blank', () => {
    expect(errorsOf({ kind: 'invalid_fields', fields: { name: 'required' } })).toStrictEqual({
      name: NAME_REQUIRED,
    });
  });

  it('[TAX-01] asks for a letter or a digit in a name from which no identifier can be built', () => {
    expect(
      errorsOf({ kind: 'invalid_fields', fields: { name: 'no_letters_or_digits' } }),
    ).toStrictEqual({
      name: 'Enter a name with at least one letter or digit, from which the type gets its identifier.',
    });
  });

  it('[TAX-01] [TAX-12] names each required element of a validated sheet left empty, in the order of the sheet', () => {
    const fields: ModificationFieldErrors = {
      documentationDifficulty: 'required',
      genericExample: 'required',
      datingRule: 'required',
      exclusionCriteria: 'required',
      inclusionCriteria: 'required',
      definition: 'required',
    };

    expect(Object.entries(errorsOf({ kind: 'invalid_fields', fields }))).toStrictEqual([
      ['definition', 'Definition is needed for a validated type: fill it in.'],
      ['inclusionCriteria', 'Inclusion criteria is needed for a validated type: fill it in.'],
      ['exclusionCriteria', 'Exclusion criteria is needed for a validated type: fill it in.'],
      ['datingRule', 'Dating rule is needed for a validated type: fill it in.'],
      ['genericExample', 'Example is needed for a validated type: fill it in.'],
      [
        'documentationDifficulty',
        'Documentation difficulty is needed for a validated type: fill it in.',
      ],
    ]);
  });

  it('[CL-TAX-14] writes the bounds of the threshold on its outlets field only', () => {
    const refusal: SheetRefusal = {
      kind: 'invalid_fields',
      fields: { coverageThreshold: 'out_of_range' },
    };

    expect(errorsOf(refusal)).toStrictEqual({ coverageThresholdOutlets: THRESHOLD_OUT_OF_RANGE });
    expect(sheetRefusalErrors(refusal, { prefix: '', bounds: OTHER_BOUNDS })).toStrictEqual({
      coverageThresholdOutlets:
        'Give the coverage threshold in whole numbers, 3 to 1,200 outlets within 2 to 9 days, or leave both empty.',
    });
  });

  it('[CL-TAX-17] says why co-occurring cases cannot be switched off', () => {
    expect(
      errorsOf({ kind: 'invalid_fields', fields: { switchedOffCriterion: 'not_offered' } }),
    ).toStrictEqual({
      switchedOffCriterion:
        'Co-occurring cases are not counted as doubtful at the moment, so they cannot be switched off: choose another criterion or none.',
    });
  });

  it('[TAX-01] [CL-TAX-14] [CL-TAX-17] keys several errors in the order of the sheet, under the prefix of its fields', () => {
    const errors = sheetRefusalErrors(
      {
        kind: 'invalid_fields',
        fields: {
          switchedOffCriterion: 'not_offered',
          coverageThreshold: 'out_of_range',
          datingRule: 'required',
          name: 'required',
        },
      },
      { prefix: 'sheet-0-', bounds: BOUNDS },
    );

    expect(Object.keys(errors)).toStrictEqual([
      'sheet-0-name',
      'sheet-0-datingRule',
      'sheet-0-coverageThresholdOutlets',
      'sheet-0-switchedOffCriterion',
    ]);
  });

  it('[TAX-21] ignores the reason of a modification, which its screen shows itself', () => {
    const withReason: ModificationFieldErrors = { reason: 'required', definition: 'required' };

    expect(errorsOf({ kind: 'invalid_fields', fields: withReason })).toStrictEqual({
      definition: 'Definition is needed for a validated type: fill it in.',
    });
  });

  it('[TAX-12] names each missing element of an incomplete sheet, the name with its own sentence', () => {
    expect(
      Object.entries(
        errorsOf({
          kind: 'incomplete_sheet',
          missing: ['name', 'definition', 'documentationDifficulty'],
        }),
      ),
    ).toStrictEqual([
      ['name', NAME_REQUIRED],
      ['definition', 'Definition is needed for a validated type: fill it in.'],
      [
        'documentationDifficulty',
        'Documentation difficulty is needed for a validated type: fill it in.',
      ],
    ]);
  });

  it('[TAX-01] [CL-TAX-17] asks for a value of the list on each forged choice', () => {
    expect(
      errorsOf({
        kind: 'unknown_choice',
        fields: ['documentationDifficulty', 'switchedOffCriterion'],
      }),
    ).toStrictEqual({
      documentationDifficulty: 'Choose one of the values in the list.',
      switchedOffCriterion: 'Choose one of the values in the list.',
    });
  });

  it('[TAX-01] [CL-TAX-17] asks for a value of the list on the forged choice alone, under the prefix of its sheet', () => {
    expect(errorsOf({ kind: 'unknown_choice', fields: ['documentationDifficulty'] })).toStrictEqual(
      { documentationDifficulty: 'Choose one of the values in the list.' },
    );
    expect(
      sheetRefusalErrors(
        { kind: 'unknown_choice', fields: ['switchedOffCriterion'] },
        { prefix: 'sheet-1-', bounds: BOUNDS },
      ),
    ).toStrictEqual({ 'sheet-1-switchedOffCriterion': 'Choose one of the values in the list.' });
  });

  it('[TAX-12] keys the missing elements of an incomplete sheet in the order of the sheet, whatever the order of the refusal', () => {
    expect(
      Object.keys(
        errorsOf({
          kind: 'incomplete_sheet',
          missing: ['documentationDifficulty', 'datingRule', 'name'],
        }),
      ),
    ).toStrictEqual(['name', 'datingRule', 'documentationDifficulty']);
  });

  it('[TAX-12] asks to confirm each unconfirmed point on its box, in the order of the refusal', () => {
    expect(
      Object.entries(
        errorsOf({ kind: 'unconfirmed_points', unconfirmed: ['no_real_person', 'public_fact'] }),
      ),
    ).toStrictEqual([
      [
        'confirmed-no_real_person',
        'Confirm this point before you go on: The example names no real person.',
      ],
      [
        'confirmed-public_fact',
        'Confirm this point before you go on: The type is recognized by a public, observable fact.',
      ],
    ]);
  });
});

describe('invalidSheetErrors', () => {
  it('[TAX-12] [CL-TAX-14] gives the errors of a split sheet on the fields of the sheet at its index', () => {
    expect(
      invalidSheetErrors(
        {
          sheetIndex: 2,
          refusal: {
            kind: 'invalid_fields',
            fields: { name: 'required', coverageThreshold: 'out_of_range' },
          },
        },
        BOUNDS,
      ),
    ).toStrictEqual({
      'sheet-2-name': NAME_REQUIRED,
      'sheet-2-coverageThresholdOutlets': THRESHOLD_OUT_OF_RANGE,
    });
    expect(
      invalidSheetErrors(
        { sheetIndex: 1, refusal: { kind: 'unconfirmed_points', unconfirmed: ['dating_press'] } },
        BOUNDS,
      ),
    ).toStrictEqual({
      'sheet-1-confirmed-dating_press':
        'Confirm this point before you go on: The dating rule gives a single reference date, established by a dated press source.',
    });
  });

  it('takes the content refusals of a merge and of a split as they stand', () => {
    expectTypeOf<
      Extract<MergeRefusal, { kind: 'invalid_fields' | 'incomplete_sheet' | 'unconfirmed_points' }>
    >().toExtend<SheetRefusal>();
    expectTypeOf<SplitSheetRefusal>().toExtend<SheetRefusal>();
  });

  it('takes the content refusals of an edit, a modification, a validation and a reactivation as they stand', () => {
    expectTypeOf<
      Extract<ModificationRefusal | ProposalEditRefusal, { kind: 'invalid_fields' }>
    >().toExtend<SheetRefusal>();
    expectTypeOf<
      Extract<ValidationRefusal, { kind: 'incomplete_sheet' | 'unconfirmed_points' }>
    >().toExtend<SheetRefusal>();
    expectTypeOf<
      Extract<ReactivationRefusal, { kind: 'unconfirmed_points' }>
    >().toExtend<SheetRefusal>();
  });
});
