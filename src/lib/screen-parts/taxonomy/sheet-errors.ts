// From the refusal of a type operation to the errors of the fields of its form, which the
// Server Actions of the type screens give their `Form`. The types are structural: the
// content refusals of `editProposal`, `modify`, `merge`, `split`, `validate` and
// `reactivate` all fit them.

import { formatCount, sentence } from '@/lib/wording';

import {
  checklistFieldName,
  isSheetElement,
  SHEET_FIELDS,
  sheetFieldNames,
  sheetPrefix,
} from './sheet-form-data';
import { checklistPointSentence, sheetFieldLabel } from './sheet-labels';

import type { SheetField, SheetParseRefusal } from './sheet-form-data';
import type {
  ChecklistPoint,
  CoverageThresholdBounds,
  ProposalFieldErrors,
  SheetElement,
} from '@/lib/taxonomy';
import type { FieldErrors } from '@/lib/ui';

/**
 * The fields of a sheet to fix: those of a proposal, and the elements of a complete sheet
 * other than the name, which keeps both errors of a proposal's (TAX-01, TAX-12).
 */
export type SheetFieldErrors = ProposalFieldErrors &
  Readonly<Partial<Record<Exclude<SheetElement, 'name'>, 'required'>>>;

/** A refusal of the content of a sheet or of its checklist, which the fields of its form show. */
export type SheetRefusal =
  | Readonly<{ kind: 'invalid_fields'; fields: SheetFieldErrors }>
  | Readonly<{ kind: 'incomplete_sheet'; missing: readonly SheetElement[] }>
  | Readonly<{ kind: 'unconfirmed_points'; unconfirmed: readonly ChecklistPoint[] }>
  | SheetParseRefusal;

/** The sentence of each field of a sheet that a refusal names. */
type FieldSentences = Readonly<Partial<Record<SheetField, string>>>;

/** The sentence of an element left empty: the name has its own (TAX-01, CL-DET-18). */
function requiredSentence(element: SheetElement): string {
  return element === 'name'
    ? sentence('taxonomy.sheetNameRequired')
    : sentence('taxonomy.sheetElementRequired', { field: sheetFieldLabel(element) });
}

/** The sentence of a threshold out of the bounds, which it writes (CL-TAX-14). */
function thresholdSentence(bounds: CoverageThresholdBounds): string {
  return sentence('taxonomy.sheetThresholdOutOfRange', {
    minOutlets: formatCount(bounds.minOutlets),
    maxOutlets: formatCount(bounds.maxOutlets),
    minDays: formatCount(bounds.minDays),
    maxDays: formatCount(bounds.maxDays),
  });
}

/** The sentence of the name's error (TAX-01, CL-TAX-02). */
function nameSentence(error: NonNullable<ProposalFieldErrors['name']>): string {
  return error === 'required'
    ? sentence('taxonomy.sheetNameRequired')
    : sentence('taxonomy.sheetNameNoLettersOrDigits');
}

/** The sentence of each element other than the name that `fields` says is required. */
function requiredElementSentences(fields: SheetFieldErrors): FieldSentences {
  return Object.fromEntries(
    SHEET_FIELDS.filter(isSheetElement)
      .filter((element) => element !== 'name' && fields[element] === 'required')
      .map((element) => [element, requiredSentence(element)]),
  );
}

/**
 * The sentence of each field that `fields` names; the threshold's on its outlets field
 * only, so that the summary lists it once (CL-TAX-14).
 */
function invalidFieldSentences(
  fields: SheetFieldErrors,
  bounds: CoverageThresholdBounds,
): FieldSentences {
  return {
    ...(fields.name !== undefined && { name: nameSentence(fields.name) }),
    ...requiredElementSentences(fields),
    ...(fields.coverageThreshold === 'out_of_range' && {
      coverageThresholdOutlets: thresholdSentence(bounds),
    }),
    ...(fields.switchedOffCriterion === 'not_offered' && {
      switchedOffCriterion: sentence('taxonomy.sheetCriterionNotOffered'),
    }),
  };
}

/** The sentence of each field of the sheet that `refusal` names. */
function fieldSentences(refusal: SheetRefusal, bounds: CoverageThresholdBounds): FieldSentences {
  switch (refusal.kind) {
    case 'invalid_fields': {
      return invalidFieldSentences(refusal.fields, bounds);
    }
    case 'incomplete_sheet': {
      return Object.fromEntries(
        refusal.missing.map((element) => [element, requiredSentence(element)]),
      );
    }
    case 'unknown_choice': {
      return Object.fromEntries(
        refusal.fields.map((field) => [field, sentence('taxonomy.sheetChoiceUnknown')]),
      );
    }
    case 'unconfirmed_points': {
      return {};
    }
  }
}

/**
 * The errors of the fields of the sheet whose names start with `prefix`, by name: the
 * fields of the sheet in their order, then the checklist points in the order of the
 * refusal (TAX-01, TAX-12, CL-TAX-14, CL-TAX-17). What a refusal says of the whole act,
 * and the reason of a modification, stay the screen's own.
 */
export function sheetRefusalErrors(
  refusal: SheetRefusal,
  options: Readonly<{ prefix: string; bounds: CoverageThresholdBounds }>,
): FieldErrors {
  const names = sheetFieldNames(options.prefix);
  const sentences = fieldSentences(refusal, options.bounds);
  const unconfirmed = refusal.kind === 'unconfirmed_points' ? refusal.unconfirmed : [];
  return Object.fromEntries([
    ...SHEET_FIELDS.flatMap((field) => {
      const error = sentences[field];
      return error === undefined ? [] : [[names[field], error] as const];
    }),
    ...unconfirmed.map(
      (point) =>
        [
          checklistFieldName(point, options.prefix),
          sentence('taxonomy.checklistPointUnconfirmed', { point: checklistPointSentence(point) }),
        ] as const,
    ),
  ]);
}

/**
 * The errors of the sheet of a split that a refusal names by its 0-based `sheetIndex`, on
 * the fields of that sheet (TAX-29).
 */
export function invalidSheetErrors(
  refusal: Readonly<{ sheetIndex: number; refusal: SheetRefusal }>,
  bounds: CoverageThresholdBounds,
): FieldErrors {
  return sheetRefusalErrors(refusal.refusal, { prefix: sheetPrefix(refusal.sheetIndex), bounds });
}
