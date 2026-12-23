'use client';

import { FormField, Select, Switch, Textarea, TextInput } from '@/lib/ui';
import { sentence } from '@/lib/wording';

import { END_FIELD, VALUE_FIELD } from './schema';

import type { ValueInput } from '@/lib/params';
import type { ReactNode } from 'react';

export type ValueFieldProps = Readonly<{
  /** The kind of the parameter's value and the bounds it holds (TRV-34, CL-TRV-16). */
  input: ValueInput;
  /** The parameter's name, which labels its control. */
  label: string;
  /** Its allowed values, as the registry writes them, under the control. */
  allowed: string;
  /** The value in force as the controls hold it, which `valueFromForm` reads back. */
  formValues: readonly string[];
}>;

/** What a control shows: the parameter's kind, name and allowed values, and the value it starts with. */
type ControlProps = Omit<ValueFieldProps, 'formValues'> & Readonly<{ value: string }>;

/** The keypad that a phone opens for a text field. */
type Keypad = 'numeric' | 'decimal' | 'text';

/**
 * The keypad of a parameter's text field: the decimal one for a decimal, whose reader takes a
 * comma or a dot; the digits alone for a whole number that cannot be negative, which has no
 * minus key; the full keyboard for every other value.
 */
function keypadOf(input: ValueInput): Keypad {
  if (input.kind === 'decimal') {
    return 'decimal';
  }
  if ((input.kind === 'integer' || input.kind === 'quota_limit') && input.min >= 0) {
    return 'numeric';
  }
  return 'text';
}

// The kinds of value that a list in one field holds.
const LIST_KINDS: ReadonlySet<ValueInput['kind']> = new Set([
  'times_of_day',
  'increasing_minutes',
  'domain_list',
]);

/** A one-line text field of the value, with the keypad of its kind. */
function TextField({ input, label, allowed, value }: ControlProps): ReactNode {
  return (
    <FormField name={VALUE_FIELD} label={label} hint={allowed}>
      <TextInput defaultValue={value} inputMode={keypadOf(input)} autoComplete="off" />
    </FormField>
  );
}

/** A list in one field, its items separated by commas or line breaks. */
function ListField({ label, allowed, value }: ControlProps): ReactNode {
  return (
    <FormField
      name={VALUE_FIELD}
      label={label}
      hint={sentence('crossCutting.parametersListHint', { allowed })}
    >
      <Textarea defaultValue={value} />
    </FormField>
  );
}

/** A range of the day in two fields, its start then its end, which the reader takes in that order. */
function RangeFields({
  label,
  allowed,
  value,
  end,
}: ControlProps & Readonly<{ end: string }>): ReactNode {
  return (
    <>
      <FormField
        name={VALUE_FIELD}
        label={sentence('crossCutting.parametersRangeStart', { parameter: label })}
        hint={allowed}
      >
        <TextInput defaultValue={value} autoComplete="off" />
      </FormField>
      <FormField
        name={END_FIELD}
        label={sentence('crossCutting.parametersRangeEnd', { parameter: label })}
      >
        <TextInput defaultValue={end} autoComplete="off" />
      </FormField>
    </>
  );
}

/**
 * The control of a parameter's value, chosen by its kind and filled with the value in force
 * (TRV-34, TRV-35): a switch, a list of choices, a list in one field, the two ends of a range
 * of the day, or one text field. It holds no bound of its own: the parameters' reader judges
 * what it sends (CL-TRV-16).
 */
export function ValueField({ formValues, ...facts }: ValueFieldProps): ReactNode {
  const { input, label, allowed } = facts;
  const [value = '', end = ''] = formValues;
  if (input.kind === 'toggle') {
    return (
      <Switch name={VALUE_FIELD} label={label} hint={allowed} defaultChecked={value === 'on'} />
    );
  }
  if (input.kind === 'choice') {
    return (
      <FormField name={VALUE_FIELD} label={label} hint={allowed}>
        <Select
          options={input.options.map((option) => ({ value: option.code, label: option.label }))}
          defaultValue={value}
        />
      </FormField>
    );
  }
  if (input.kind === 'time_range') {
    return <RangeFields {...facts} value={value} end={end} />;
  }
  return LIST_KINDS.has(input.kind) ? (
    <ListField {...facts} value={value} />
  ) : (
    <TextField {...facts} value={value} />
  );
}
