'use client';

import { Checkbox, FormField, Select, Textarea, TextInput } from '@/lib/ui';
import { formatCount, sentence } from '@/lib/wording';

import { isSheetElement, sheetFieldNames } from './sheet-form-data';
import {
  documentationDifficultyOptions,
  sheetFieldLabel,
  switchedOffCriterionOptions,
} from './sheet-labels';

import type { SheetDefaults, SheetField, SheetFieldNames } from './sheet-form-data';
import type { CoverageThresholdBounds } from '@/lib/taxonomy';
import type { ReactNode } from 'react';

export type SheetFieldsProps = Readonly<{
  /** '' for a form of one sheet, `sheetPrefix(index)` for each sheet of a form of several. */
  prefix: string;
  /** The values the fields start with: a stored sheet, or nothing for a new one. */
  defaults?: SheetDefaults;
  /** The bounds of the coverage threshold, which its hint names (CL-TAX-14). */
  bounds: CoverageThresholdBounds;
  /** Whether the sheet must be complete: the six elements of TAX-01 then carry the required mark. */
  isComplete: boolean;
  /** The criterion field, shown only where the operation takes it, and whether co-occurring cases are offered. */
  criterion?: Readonly<{ offersCoOccurring: boolean }>;
  /** False for a calendar-derived type, which stays known in advance (CL-TAX-20); true when left out. */
  showsKnownInAdvance?: boolean;
}>;

/** What every field of one sheet knows: its names, its defaults and whether it must be complete. */
type SheetGroup = Readonly<{
  names: SheetFieldNames;
  defaults: SheetDefaults;
  isComplete: boolean;
}>;

type FieldProps = Readonly<{
  group: SheetGroup;
  field: SheetField;
  hint?: string;
  children: ReactNode;
}>;

type LongTextField =
  | 'definition'
  | 'inclusionCriteria'
  | 'exclusionCriteria'
  | 'datingRule'
  | 'genericExample'
  | 'cautionNotes';

const NO_DEFAULTS: SheetDefaults = {};

/**
 * The value a field of text starts with, when the sheet has one: a number of the
 * threshold written as its digits, which the parsing reads back.
 */
function defaultOf(value: string | number | null | undefined): Readonly<{ defaultValue?: string }> {
  return value === null || value === undefined ? {} : { defaultValue: String(value) };
}

/**
 * The words of the required mark of `field`: the name always, the other elements of
 * TAX-01 when the sheet must be complete (TAX-12).
 */
function requiredMarkOf(field: SheetField, isComplete: boolean): string | undefined {
  const isRequired = field === 'name' || (isComplete && isSheetElement(field));
  return isRequired ? sentence('interface.requiredMark') : undefined;
}

/** A field of the sheet, named, labeled and marked as its group says (IHM-62). */
function Field({ group, field, hint, children }: FieldProps): ReactNode {
  const requiredMark = requiredMarkOf(field, group.isComplete);
  return (
    <FormField
      name={group.names[field]}
      label={sheetFieldLabel(field)}
      {...(hint !== undefined && { hint })}
      {...(requiredMark !== undefined && { requiredMark })}
    >
      {children}
    </FormField>
  );
}

/** A text of several lines of the sheet, starting with its stored value. */
function LongText({
  group,
  field,
}: Readonly<{ group: SheetGroup; field: LongTextField }>): ReactNode {
  return (
    <Field group={group} field={field}>
      <Textarea {...defaultOf(group.defaults[field])} />
    </Field>
  );
}

/** One of the two marks of the sheet, a box to check (TAX-01, DSN-35). */
function Mark({
  group,
  field,
}: Readonly<{ group: SheetGroup; field: 'knownInAdvance' | 'isIntimateSubject' }>): ReactNode {
  return (
    <Checkbox
      name={group.names[field]}
      label={sheetFieldLabel(field)}
      defaultChecked={group.defaults[field] === true}
    />
  );
}

/** The two fields of the coverage threshold, the outlets field naming the bounds (CL-TAX-14). */
function Threshold({
  group,
  bounds,
}: Readonly<{ group: SheetGroup; bounds: CoverageThresholdBounds }>): ReactNode {
  const hint = sentence('taxonomy.sheetThresholdHint', {
    minOutlets: formatCount(bounds.minOutlets),
    maxOutlets: formatCount(bounds.maxOutlets),
    minDays: formatCount(bounds.minDays),
    maxDays: formatCount(bounds.maxDays),
  });
  return (
    <>
      <Field group={group} field="coverageThresholdOutlets" hint={hint}>
        <TextInput inputMode="numeric" {...defaultOf(group.defaults.coverageThresholdOutlets)} />
      </Field>
      <Field group={group} field="coverageThresholdDays">
        <TextInput inputMode="numeric" {...defaultOf(group.defaults.coverageThresholdDays)} />
      </Field>
    </>
  );
}

/**
 * The fields of one type sheet, in the order of `SheetField`, each named under the group's
 * prefix and labeled by its glossary label, the required ones marked (TAX-01, TAX-12,
 * CL-TAX-14, CL-TAX-17, CL-TAX-20, IHM-62). It has no heading and no error of its own:
 * the `Form` around it gives each field its error by name.
 */
export function SheetFields({
  prefix,
  defaults = NO_DEFAULTS,
  bounds,
  isComplete,
  criterion,
  showsKnownInAdvance = true,
}: SheetFieldsProps): ReactNode {
  const group: SheetGroup = { names: sheetFieldNames(prefix), defaults, isComplete };
  return (
    <div className="flex flex-col gap-6">
      <Field group={group} field="name">
        <TextInput {...defaultOf(defaults.name)} />
      </Field>
      <LongText group={group} field="definition" />
      <LongText group={group} field="inclusionCriteria" />
      <LongText group={group} field="exclusionCriteria" />
      <LongText group={group} field="datingRule" />
      {showsKnownInAdvance && <Mark group={group} field="knownInAdvance" />}
      <LongText group={group} field="genericExample" />
      <Field group={group} field="documentationDifficulty">
        <Select
          options={documentationDifficultyOptions()}
          defaultValue={defaults.documentationDifficulty ?? ''}
        />
      </Field>
      <LongText group={group} field="cautionNotes" />
      <Mark group={group} field="isIntimateSubject" />
      <Threshold group={group} bounds={bounds} />
      {criterion !== undefined && (
        <Field group={group} field="switchedOffCriterion">
          <Select
            options={switchedOffCriterionOptions(criterion.offersCoOccurring)}
            defaultValue={defaults.switchedOffCriterion ?? ''}
          />
        </Field>
      )}
    </div>
  );
}
