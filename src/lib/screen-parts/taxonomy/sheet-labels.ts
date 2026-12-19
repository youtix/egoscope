// The words of the fields of a type sheet and of the points of its checklist, and the
// options of its two choices. The stored values of those choices are written here, since
// a part may not import `@/lib/db`: a test pins them to the columns of `event_types`.

import { sentence, valueLabel } from '@/lib/wording';

import type { SheetField } from './sheet-form-data';
import type { ChecklistPoint, DocumentationDifficulty, SwitchedOffCriterion } from '@/lib/taxonomy';
import type { SelectOption } from '@/lib/ui';

/** The documentation difficulties, in the order of `event_types.documentation_difficulty` (TAX-01). */
export const DOCUMENTATION_DIFFICULTIES: readonly DocumentationDifficulty[] = [
  'easy',
  'medium',
  'hard',
];

/** The criteria a type may switch off, in the order of `event_types.switched_off_criterion` (ADR 0016). */
export const SWITCHABLE_CRITERIA: readonly SwitchedOffCriterion[] = [
  'playing_time_too_low',
  'injury_return',
  'unusual_stakes',
  'opponent_strength',
  'co_occurring',
];

// The criterion offered only while its parameter is on, or when the sheet already holds it (CL-TAX-17).
const CO_OCCURRING: SwitchedOffCriterion = 'co_occurring';

const FIELD_LABELS: Readonly<Record<SheetField, string>> = {
  name: sentence('taxonomy.fieldName'),
  definition: sentence('taxonomy.fieldDefinition'),
  inclusionCriteria: sentence('taxonomy.fieldInclusionCriteria'),
  exclusionCriteria: sentence('taxonomy.fieldExclusionCriteria'),
  datingRule: sentence('taxonomy.fieldDatingRule'),
  knownInAdvance: sentence('taxonomy.fieldKnownInAdvance'),
  genericExample: sentence('taxonomy.fieldExample'),
  documentationDifficulty: sentence('taxonomy.fieldDocumentationDifficulty'),
  cautionNotes: sentence('taxonomy.fieldCautionNotes'),
  isIntimateSubject: sentence('taxonomy.fieldIntimateSubject'),
  coverageThresholdOutlets: sentence('taxonomy.fieldCoverageThresholdOutlets'),
  coverageThresholdDays: sentence('taxonomy.fieldCoverageThresholdDays'),
  switchedOffCriterion: sentence('taxonomy.fieldCriterionSwitchedOff'),
};

/** The label of a field of a type sheet (TAX-01, CL-TAX-14, CL-TAX-17). */
export function sheetFieldLabel(field: SheetField): string {
  return FIELD_LABELS[field];
}

/**
 * The sentence of a point of the clean-and-datable checklist (TAX-12, CL-TAX-20): a switch
 * over the union, which the type checker refuses with a point missing, the points being
 * stored values that no object key may spell.
 */
export function checklistPointSentence(point: ChecklistPoint): string {
  switch (point) {
    case 'public_fact': {
      return sentence('taxonomy.checklistPublicFact');
    }
    case 'yes_or_no_criteria': {
      return sentence('taxonomy.checklistYesOrNo');
    }
    case 'single_type': {
      return sentence('taxonomy.checklistSingleType');
    }
    case 'player_by_name': {
      return sentence('taxonomy.checklistPlayerByName');
    }
    case 'independent_of_measured_game': {
      return sentence('taxonomy.checklistIndependentOfGame');
    }
    case 'dating_press': {
      return sentence('taxonomy.checklistDatingPress');
    }
    case 'dating_schedule': {
      return sentence('taxonomy.checklistDatingSchedule');
    }
    case 'difficulty_given': {
      return sentence('taxonomy.checklistDifficultyGiven');
    }
    case 'no_real_person': {
      return sentence('taxonomy.checklistNoRealPerson');
    }
  }
}

/** The option of no value, which a choice of a sheet may keep (TAX-01, CL-TAX-17). */
function noneOption(): SelectOption {
  return { value: '', label: sentence('taxonomy.valueNone') };
}

/** The options of the documentation difficulty: none, then each difficulty (TAX-01, TAX-08). */
export function documentationDifficultyOptions(): readonly SelectOption[] {
  return [
    noneOption(),
    ...DOCUMENTATION_DIFFICULTIES.map((value) => ({
      value,
      label: valueLabel('DocumentationDifficulty', value),
    })),
  ];
}

/**
 * The options of the criterion switched off: none, then each criterion a type may switch
 * off, co-occurring cases only when `isCoOccurringOffered` (ADR 0016, CL-TAX-17).
 */
export function switchedOffCriterionOptions(
  isCoOccurringOffered: boolean,
): readonly SelectOption[] {
  return [
    noneOption(),
    ...SWITCHABLE_CRITERIA.filter((value) => isCoOccurringOffered || value !== CO_OCCURRING).map(
      (value) => ({ value, label: valueLabel('DoubtfulCaseCriterion', value) }),
    ),
  ];
}
