import { describe, expect, it } from 'vitest';

import { eventTypes } from '@/lib/db';

import { parseProposalSheet, parseSwitchedOffCriterion } from './sheet-form-data';
import {
  checklistPointSentence,
  documentationDifficultyOptions,
  sheetFieldLabel,
  switchedOffCriterionOptions,
} from './sheet-labels';

import type { SheetField } from './sheet-form-data';
import type { ChecklistPoint } from '@/lib/taxonomy';

/** A form's data that sends `value` under `name`. */
function formWith(name: string, value: string): FormData {
  const formData = new FormData();
  formData.set(name, value);
  return formData;
}

/** The values of `options` after the option of no value. */
const valuesAfterNone = (options: readonly Readonly<{ value: string }>[]): readonly string[] =>
  options.slice(1).map((option) => option.value);

describe('the labels of a sheet', () => {
  it('[TAX-01] [CL-TAX-14] [CL-TAX-17] labels each field of a sheet by its glossary label', () => {
    const fields: readonly SheetField[] = [
      'name',
      'definition',
      'inclusionCriteria',
      'exclusionCriteria',
      'datingRule',
      'knownInAdvance',
      'genericExample',
      'documentationDifficulty',
      'cautionNotes',
      'isIntimateSubject',
      'coverageThresholdOutlets',
      'coverageThresholdDays',
      'switchedOffCriterion',
    ];

    expect(fields.map((field) => sheetFieldLabel(field))).toStrictEqual([
      'Name',
      'Definition',
      'Inclusion criteria',
      'Exclusion criteria',
      'Dating rule',
      'Known in advance',
      'Example',
      'Documentation difficulty',
      'Caution notes',
      'Intimate subject',
      'Coverage threshold, outlets',
      'Coverage threshold, days',
      'Criterion switched off',
    ]);
  });

  it('[TAX-12] [CL-TAX-20] writes each point of the checklist by its sentence, the dating point in both forms', () => {
    const points: readonly ChecklistPoint[] = [
      'public_fact',
      'yes_or_no_criteria',
      'single_type',
      'player_by_name',
      'independent_of_measured_game',
      'dating_press',
      'dating_schedule',
      'difficulty_given',
      'no_real_person',
    ];

    expect(points.map((point) => checklistPointSentence(point))).toStrictEqual([
      'The type is recognized by a public, observable fact.',
      'The criteria allow a yes-or-no decision.',
      'No fact belongs both to this type and to another validated type.',
      'The fact targets a player by name.',
      'No criterion depends on the measured game.',
      'The dating rule gives a single reference date, established by a dated press source.',
      'The dating rule gives a single reference date, established by the schedule.',
      'The documentation difficulty is given.',
      'The example names no real person.',
    ]);
  });
});

describe('the options of the two choices of a sheet', () => {
  it('[TAX-01] [TAX-08] offers no difficulty, then each difficulty by its label', () => {
    expect(documentationDifficultyOptions()).toStrictEqual([
      { value: '', label: 'None' },
      { value: 'easy', label: 'Easy' },
      { value: 'medium', label: 'Medium' },
      { value: 'hard', label: 'Hard' },
    ]);
  });

  it('[CL-TAX-17] offers no criterion, then each switchable criterion, co-occurring cases while they are offered', () => {
    expect(switchedOffCriterionOptions(true)).toStrictEqual([
      { value: '', label: 'None' },
      { value: 'playing_time_too_low', label: 'Playing time too low' },
      { value: 'injury_return', label: 'Return from injury' },
      { value: 'unusual_stakes', label: 'Unusual stakes' },
      { value: 'opponent_strength', label: 'Opponent strength' },
      { value: 'co_occurring', label: 'Co-occurring' },
    ]);
    expect(switchedOffCriterionOptions(false)).toStrictEqual([
      { value: '', label: 'None' },
      { value: 'playing_time_too_low', label: 'Playing time too low' },
      { value: 'injury_return', label: 'Return from injury' },
      { value: 'unusual_stakes', label: 'Unusual stakes' },
      { value: 'opponent_strength', label: 'Opponent strength' },
    ]);
  });

  it('[TAX-01] [CL-TAX-17] offers exactly the values of the stored columns, in their order', () => {
    expect(valuesAfterNone(documentationDifficultyOptions())).toStrictEqual(
      eventTypes.documentationDifficulty.enumValues,
    );
    expect(valuesAfterNone(switchedOffCriterionOptions(true))).toStrictEqual(
      eventTypes.switchedOffCriterion.enumValues,
    );
  });

  it('[TAX-01] [CL-TAX-17] lets the parsing accept every value of the stored columns', () => {
    const difficulties = eventTypes.documentationDifficulty.enumValues.map((value) => {
      const parsed = parseProposalSheet(formWith('documentationDifficulty', value), '');
      return parsed.ok ? parsed.value.documentationDifficulty : parsed.error;
    });
    const criteria = eventTypes.switchedOffCriterion.enumValues.map((value) => {
      const parsed = parseSwitchedOffCriterion(formWith('switchedOffCriterion', value), '');
      return parsed.ok ? parsed.value : parsed.error;
    });

    expect(difficulties).toStrictEqual(eventTypes.documentationDifficulty.enumValues);
    expect(criteria).toStrictEqual(eventTypes.switchedOffCriterion.enumValues);
  });
});
