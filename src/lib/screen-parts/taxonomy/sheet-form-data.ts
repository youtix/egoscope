// The names under which the fields of a type sheet and the points of its checklist send
// their values, and the reading of those values from a form's data, which the Server
// Actions of the type screens share with the views that name the fields. A plain module:
// a server module that imported these names from a client component would get a client
// reference, not the values.

import { err, ok } from '@/lib/result';

import { DOCUMENTATION_DIFFICULTIES, SWITCHABLE_CRITERIA } from './sheet-labels';

import type { Result } from '@/lib/result';
import type {
  ChecklistPoint,
  CoverageThreshold,
  DocumentationDifficulty,
  ModifiedSheet,
  ProposalSheet,
  SheetContent,
  SheetElement,
  SwitchedOffCriterion,
  ValidationChecklist,
} from '@/lib/taxonomy';

/**
 * A field of a type sheet, in the order of `SheetContent`, then the criterion, as the
 * versions block lists them: the order of the fields on screen and of the keys of their
 * errors (TAX-01, CL-TAX-14, CL-TAX-17).
 */
export type SheetField =
  | 'name'
  | 'definition'
  | 'inclusionCriteria'
  | 'exclusionCriteria'
  | 'datingRule'
  | 'knownInAdvance'
  | 'genericExample'
  | 'documentationDifficulty'
  | 'cautionNotes'
  | 'isIntimateSubject'
  | 'coverageThresholdOutlets'
  | 'coverageThresholdDays'
  | 'switchedOffCriterion';

/** The name under which each field of one sheet sends its value. */
export type SheetFieldNames = Readonly<Record<SheetField, string>>;

/**
 * The values the fields of a sheet start with: a stored sheet with its criterion, or
 * nothing for a new one.
 */
export type SheetDefaults = Readonly<
  Partial<SheetContent & { switchedOffCriterion: SwitchedOffCriterion | null }>
>;

/** A choice that is none of the values of its list, which only a forged request sends. */
export type SheetParseRefusal = Readonly<{
  kind: 'unknown_choice';
  fields: readonly ChoiceField[];
}>;

/** A field whose value is one of a list. */
type ChoiceField = 'documentationDifficulty' | 'switchedOffCriterion';

/** The fields of a sheet in their order (`SheetField`). */
export const SHEET_FIELDS: readonly SheetField[] = [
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

// The elements that TAX-01 requires before a validation, the name first (TAX-12); the type
// checker refuses one missing or one too many.
const SHEET_ELEMENTS = {
  name: true,
  definition: true,
  inclusionCriteria: true,
  exclusionCriteria: true,
  datingRule: true,
  genericExample: true,
  documentationDifficulty: true,
} satisfies Readonly<Record<SheetElement, true>>;

// The texts of a sheet other than its name, which the form sends as typed.
const TEXT_FIELDS = [
  'definition',
  'inclusionCriteria',
  'exclusionCriteria',
  'datingRule',
  'genericExample',
  'cautionNotes',
] as const;
type TextField = (typeof TEXT_FIELDS)[number];

const CHOICE_FIELDS: readonly ChoiceField[] = ['documentationDifficulty', 'switchedOffCriterion'];

// What a checked box sends.
const CHECKED = 'on';
// A whole number written in decimal digits, the only form a threshold field is read in.
const DIGITS = /^\d+$/u;

/** Whether `field` is an element that TAX-01 requires before a validation (TAX-12). */
export function isSheetElement(field: SheetField): field is SheetElement {
  return Object.hasOwn(SHEET_ELEMENTS, field);
}

/**
 * The prefix of the names of the sheet at `index`, 0-based, of a form that holds several
 * sheets, as a split does (TAX-29); a form of one sheet uses the prefix `''`.
 */
export function sheetPrefix(index: number): string {
  return `sheet-${String(index)}-`;
}

/** The name of each field of the sheet whose names start with `prefix` (TAX-01). */
export function sheetFieldNames(prefix: string): SheetFieldNames {
  const named = (field: SheetField): string => `${prefix}${field}`;
  return {
    name: named('name'),
    definition: named('definition'),
    inclusionCriteria: named('inclusionCriteria'),
    exclusionCriteria: named('exclusionCriteria'),
    datingRule: named('datingRule'),
    knownInAdvance: named('knownInAdvance'),
    genericExample: named('genericExample'),
    documentationDifficulty: named('documentationDifficulty'),
    cautionNotes: named('cautionNotes'),
    isIntimateSubject: named('isIntimateSubject'),
    coverageThresholdOutlets: named('coverageThresholdOutlets'),
    coverageThresholdDays: named('coverageThresholdDays'),
    switchedOffCriterion: named('switchedOffCriterion'),
  };
}

/** The name of the box of a checklist point of the sheet whose names start with `prefix` (TAX-12). */
export function checklistFieldName(point: ChecklistPoint, prefix: string): string {
  return `${prefix}confirmed-${point}`;
}

/** The text sent under `name`, or none when the form sent no text under it. */
function sentText(formData: FormData, name: string): string | undefined {
  const value = formData.get(name);
  return typeof value === 'string' ? value : undefined;
}

/** Whether the box named `name` was sent checked. */
function isChecked(formData: FormData, name: string): boolean {
  return formData.get(name) === CHECKED;
}

/**
 * The choice sent under `name`: none for `''` or nothing, one of `values`, or a refusal
 * for anything else.
 */
function readChoice<T extends string>(
  formData: FormData,
  name: string,
  values: readonly T[],
): Result<T | null, 'unknown_choice'> {
  const sent = sentText(formData, name);
  if (sent === undefined || sent === '') {
    return ok(null);
  }
  const value = values.find((known) => known === sent);
  return value === undefined ? err('unknown_choice') : ok(value);
}

/** The refusal that names each field of `choices` whose choice is unknown (`readChoice`). */
function unknownChoice(
  choices: Readonly<Partial<Record<ChoiceField, Result<unknown, 'unknown_choice'>>>>,
): SheetParseRefusal {
  return {
    kind: 'unknown_choice',
    fields: CHOICE_FIELDS.filter((field) => choices[field]?.ok === false),
  };
}

/** The number that `text`, trimmed, writes in decimal digits, or `NaN`, which the operations refuse. */
function wholeNumber(text: string): number {
  return DIGITS.test(text) ? Number(text) : NaN;
}

/**
 * The coverage threshold that the two fields write: none when both are absent or blank,
 * otherwise both numbers, which the operations judge (CL-TAX-14).
 */
function thresholdOf(
  formData: FormData,
  names: SheetFieldNames,
): Readonly<{ coverageThreshold?: CoverageThreshold }> {
  const outlets = sentText(formData, names.coverageThresholdOutlets)?.trim() ?? '';
  const days = sentText(formData, names.coverageThresholdDays)?.trim() ?? '';
  return outlets === '' && days === ''
    ? {}
    : { coverageThreshold: { outlets: wholeNumber(outlets), days: wholeNumber(days) } };
}

/** The texts of a sheet that the form sent, each as typed, blank included. */
function textsOf(
  formData: FormData,
  names: SheetFieldNames,
): Readonly<Partial<Record<TextField, string>>> {
  return Object.fromEntries(
    TEXT_FIELDS.flatMap((field) => {
      const value = sentText(formData, names[field]);
      return value === undefined ? [] : [[field, value] as const];
    }),
  );
}

/** The sheet without its criterion, the documentation difficulty already read. */
function contentOf(
  formData: FormData,
  names: SheetFieldNames,
  difficulty: DocumentationDifficulty | null,
): ModifiedSheet {
  return {
    name: sentText(formData, names.name) ?? '',
    ...textsOf(formData, names),
    knownInAdvance: isChecked(formData, names.knownInAdvance),
    ...(difficulty !== null && { documentationDifficulty: difficulty }),
    isIntimateSubject: isChecked(formData, names.isIntimateSubject),
    ...thresholdOf(formData, names),
  };
}

/**
 * The sheet of a proposal that the form sent under `prefix`, each value as the owner typed
 * it, for `editProposal` and each sheet of `split` to judge (TAX-01, TAX-20, TAX-29,
 * CL-TAX-14, CL-TAX-17); a choice outside its list is refused.
 */
export function parseProposalSheet(
  formData: FormData,
  prefix: string,
): Result<ProposalSheet, SheetParseRefusal> {
  const names = sheetFieldNames(prefix);
  const difficulty = readChoice(
    formData,
    names.documentationDifficulty,
    DOCUMENTATION_DIFFICULTIES,
  );
  const criterion = readChoice(formData, names.switchedOffCriterion, SWITCHABLE_CRITERIA);
  if (!difficulty.ok || !criterion.ok) {
    return err(
      unknownChoice({ documentationDifficulty: difficulty, switchedOffCriterion: criterion }),
    );
  }
  return ok({
    ...contentOf(formData, names, difficulty.value),
    ...(criterion.value !== null && { switchedOffCriterion: criterion.value }),
  });
}

/**
 * The validated sheet that the form sent under `prefix`, for `modify` and `merge` to
 * judge (TAX-21, TAX-27): it never reads the criterion, which `setSwitchedOffCriterion`
 * changes (CL-TAX-17).
 */
export function parseModifiedSheet(
  formData: FormData,
  prefix: string,
): Result<ModifiedSheet, SheetParseRefusal> {
  const names = sheetFieldNames(prefix);
  const difficulty = readChoice(
    formData,
    names.documentationDifficulty,
    DOCUMENTATION_DIFFICULTIES,
  );
  return difficulty.ok
    ? ok(contentOf(formData, names, difficulty.value))
    : err(unknownChoice({ documentationDifficulty: difficulty }));
}

/**
 * The criterion that the form sent under `prefix`, none for `''`, for
 * `setSwitchedOffCriterion` to judge (CL-TAX-17, ADR 0016).
 */
export function parseSwitchedOffCriterion(
  formData: FormData,
  prefix: string,
): Result<SwitchedOffCriterion | null, SheetParseRefusal> {
  const criterion = readChoice(
    formData,
    sheetFieldNames(prefix).switchedOffCriterion,
    SWITCHABLE_CRITERIA,
  );
  return criterion.ok ? criterion : err(unknownChoice({ switchedOffCriterion: criterion }));
}

/**
 * The points of `points` whose box the form sent checked under `prefix`, in the order of
 * `points`: a point that `points` does not hold is ignored, whatever the form sends
 * (TAX-12, CL-TAX-20).
 */
export function parseConfirmedPoints(
  formData: FormData,
  points: ValidationChecklist,
  prefix: string,
): readonly ChecklistPoint[] {
  return points.filter((point) => isChecked(formData, checklistFieldName(point, prefix)));
}
