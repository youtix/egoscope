'use client';

import NextForm from 'next/form';
import { useEffect, useId, useMemo, useRef } from 'react';

import { Button } from './button';
import { Checkbox } from './checkbox';
import { DateInput } from './date-input';
import { ErrorSummary } from './error-summary';
import { FormContext } from './form-context';
import { FormField } from './form-field';
import { LinkButton } from './link-button';
import { Select } from './select';
import { TextInput } from './text-input';

import type { FieldErrors } from './form-context';
import type { SelectOption } from './select';
import type { DefinedTerm } from '@/lib/wording';
import type { Route } from 'next';
import type { ReactNode } from 'react';

/** One date of a period: the name of its parameter, its label, and the date that the address applies. */
type DateBound = Readonly<{ name: string; label: string; value: string }>;

/**
 * One field of a filter, with the value that the screen's address applies now: a
 * choice in a closed list, whose option that applies no filter has the value `''`
 * and comes first; a search by text; a period of two dates, each optional, named
 * by its legend; or a mark, which sends `on` when ticked and nothing otherwise.
 * A choice, a search or a mark whose label is the first one of a term of glossary
 * section 7.7 takes `term`, as a FormField does, and opens its definition beside
 * the label (IHM-15, CL-IHM-26). A period takes none: its legend and its two dates
 * are the shared "Period", "First day" and "Last day" of every screen, none of
 * which is a term.
 */
export type FilterField =
  | Readonly<{
      kind: 'choice';
      name: string;
      label: string;
      term?: DefinedTerm | undefined;
      options: readonly SelectOption[];
      value: string;
    }>
  | Readonly<{
      kind: 'search';
      name: string;
      label: string;
      term?: DefinedTerm | undefined;
      value: string;
    }>
  | Readonly<{ kind: 'period'; legend: string; hint?: string; from: DateBound; to: DateBound }>
  | Readonly<{
      kind: 'flag';
      name: string;
      label: string;
      term?: DefinedTerm | undefined;
      checked: boolean;
    }>;

export type FilterFormProps<T extends string> = Readonly<{
  /** What the filter applies to, which names its search landmark. */
  label: string;
  /** The path of the screen, which the filter loads with its values as parameters. */
  path: Route<T>;
  fields: readonly FilterField[];
  /** The label of the button that applies the filters. */
  applyLabel: string;
  /** The label of the link back to the unfiltered view, which the screen passes while a filter applies. */
  resetLabel?: string;
  /** What the address asked for and the screen refused: the summary's title and each field's error. */
  refusal?: Readonly<{ title: string; errors: FieldErrors }>;
}>;

// What a ticked mark sends, as a checkbox does.
const TICKED = 'on';
const NO_ERRORS: FieldErrors = {};

// Each field takes a share of the row, so that a phone shows one per row; a
// period takes two shares and the gap between them, so that its two dates sit
// side by side when the row has room for both.
const FIELD_CLASSES = 'min-w-0 flex-1 basis-48';
const PERIOD_CLASSES = 'min-w-0 flex-1 basis-99';

/** The parameters that the fields send, each with the value that the address applies. */
function fieldEntries(field: FilterField): [string, string][] {
  switch (field.kind) {
    case 'period': {
      return [
        [field.from.name, field.from.value],
        [field.to.name, field.to.value],
      ];
    }
    case 'flag': {
      return [[field.name, field.checked ? TICKED : '']];
    }
    case 'choice':
    case 'search': {
      return [[field.name, field.value]];
    }
  }
}

/**
 * Shows in each control of `form` the value that `applied`, a query string, gives
 * it. A choice whose value is none of its options shows its first, as the browser
 * shows it on the first render.
 */
function showApplied(form: HTMLFormElement, applied: string): void {
  const entries = new URLSearchParams(applied);
  for (const [name, value] of entries) {
    const control = form.elements.namedItem(name);
    if (control instanceof HTMLInputElement && control.type === 'checkbox') {
      control.checked = value === TICKED;
    } else if (control instanceof HTMLInputElement) {
      control.value = value;
    } else if (control instanceof HTMLSelectElement) {
      control.value = value;
      control.selectedIndex = Math.max(control.selectedIndex, 0);
    }
  }
}

/**
 * A submission of this form whose address has not loaded yet: the query string
 * that it loads, in the form of `sortedQuery`, and whether the owner has changed
 * a field since.
 */
type Submission = Readonly<{ query: string; changedSince: boolean }>;

/** A query string with its parameters sorted, so that two orders of the same ones compare equal. */
function sortedQuery(params: URLSearchParams): string {
  params.sort();
  return params.toString();
}

/**
 * The query string that a submission of `form` loads: the text entries of its
 * data, in their order, as `next/form` sends them.
 */
function submittedQuery(form: HTMLFormElement): string {
  const entries = [...new FormData(form)].filter(
    (entry): entry is [string, string] => typeof entry[1] === 'string',
  );
  return sortedQuery(new URLSearchParams(entries));
}

/**
 * Whether the new address, the query string `address`, leaves the fields as the
 * owner left them: it is the address of the form's last submission, and the
 * owner changed a field since, before its result loaded.
 */
function shouldKeepOwnerChoices(submission: Submission | null, address: string): boolean {
  return (
    submission !== null &&
    submission.changedSince &&
    submission.query === sortedQuery(new URLSearchParams(address))
  );
}

type PeriodFieldsProps = Readonly<{ period: Extract<FilterField, { kind: 'period' }> }>;

/** A period: a group named by its legend and described by its hint, holding its two dates. */
function PeriodFields({ period }: PeriodFieldsProps): ReactNode {
  const hintId = useId();
  const { legend, hint, from, to } = period;
  return (
    <fieldset aria-describedby={hint === undefined ? undefined : hintId} className="min-w-0">
      <legend className="mb-1.5 leading-snug font-medium">{legend}</legend>
      {hint !== undefined && (
        <p id={hintId} className="mb-1.5 text-sm text-ink-muted">
          {hint}
        </p>
      )}
      <div className="flex flex-wrap items-end gap-3">
        {[from, to].map((bound) => (
          <div key={bound.name} className={FIELD_CLASSES}>
            <FormField name={bound.name} label={bound.label}>
              <DateInput defaultValue={bound.value} />
            </FormField>
          </div>
        ))}
      </div>
    </fieldset>
  );
}

type FilterControlProps = Readonly<{ field: FilterField }>;

/** One field of the filter, in its share of the row. */
function FilterControl({ field }: FilterControlProps): ReactNode {
  switch (field.kind) {
    case 'choice': {
      return (
        <div className={FIELD_CLASSES}>
          <FormField name={field.name} label={field.label} term={field.term}>
            <Select options={field.options} defaultValue={field.value} />
          </FormField>
        </div>
      );
    }
    case 'search': {
      return (
        <div className={FIELD_CLASSES}>
          <FormField name={field.name} label={field.label} term={field.term}>
            <TextInput type="search" defaultValue={field.value} enterKeyHint="search" />
          </FormField>
        </div>
      );
    }
    case 'period': {
      return (
        <div className={PERIOD_CLASSES}>
          <PeriodFields period={field} />
        </div>
      );
    }
    case 'flag': {
      return (
        <div className={FIELD_CLASSES}>
          <Checkbox
            name={field.name}
            label={field.label}
            term={field.term}
            defaultChecked={field.checked}
          />
        </div>
      );
    }
  }
}

/**
 * The filter of a screen, its only filter form (IHM-18): any number of fields, a
 * choice, a search, a period or a mark, applied together on its button, never on
 * their own while the owner is still choosing. It is a form of the screen's own
 * address, so that a filtered view can be reloaded, shared and reached with the
 * back button, and works before the page's code has loaded; every field is sent,
 * an empty one included. Its fields show what the address applies, again each
 * time the address changes (Apply, the way back, the back button, a page link),
 * so that the screen beside them shows the active filter (IHM-49); while the
 * address stays the same, and when the page's code loads, they keep what the
 * owner typed. What the owner changes after applying, before the result loads,
 * stays when that result loads, so that the next press applies it. It reads the
 * address from the browser after each of its renders, not from the router, so
 * that it renders outside the router too, as in a test; it must therefore render
 * again at each navigation, as the fresh fields that a server component gives it
 * make it do, whereas a client parent that kept its element would leave the
 * fields on the last address. A refused value heads the
 * form in a summary that takes the focus and shows beside its field; the
 * browser's own checks are off, since the server
 * checks in the app's words. The link back to the unfiltered view shows when the
 * screen passes its label. Each field is labeled (IHM-62), on a target a thumb
 * hits comfortably and with its error written (IHM-61), and the fields wrap one
 * per row as the text grows (IHM-60).
 */
export function FilterForm<T extends string>({
  label,
  path,
  fields,
  applyLabel,
  resetLabel,
  refusal,
}: FilterFormProps<T>): ReactNode {
  const formId = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const errors = refusal?.errors ?? NO_ERRORS;
  const state = useMemo(() => ({ formId, errors }), [formId, errors]);
  const applied = new URLSearchParams(fields.flatMap((field) => fieldEntries(field))).toString();
  // The query string of the address whose values the fields last showed, null
  // before the first render's effect: the fields follow a new address, never a
  // render of the same one nor the first, a hydration included. The address is
  // read after each render, outside the router's context, since the router writes
  // a new address into the history before the effects of the render that shows it.
  const shownAddressRef = useRef<string | null>(null);
  // The submission of this form whose address has not loaded yet, forgotten at
  // each new address: when that address is its own and the owner changed a field
  // since, the fields keep the owner's choices.
  const submissionRef = useRef<Submission | null>(null);
  useEffect(() => {
    const address = new URLSearchParams(globalThis.location.search).toString();
    const shownAddress = shownAddressRef.current;
    shownAddressRef.current = address;
    if (shownAddress === null || shownAddress === address) {
      return;
    }
    const submission = submissionRef.current;
    submissionRef.current = null;
    if (!shouldKeepOwnerChoices(submission, address) && formRef.current !== null) {
      showApplied(formRef.current, applied);
    }
  });
  return (
    <FormContext value={state}>
      <NextForm
        ref={formRef}
        action={path}
        scroll={false}
        role="search"
        aria-label={label}
        noValidate
        className="flex flex-wrap items-end gap-3"
        onSubmit={(event) => {
          submissionRef.current = {
            query: submittedQuery(event.currentTarget),
            changedSince: false,
          };
        }}
        onChange={() => {
          const submission = submissionRef.current;
          if (submission !== null) {
            submissionRef.current = { ...submission, changedSince: true };
          }
        }}
      >
        {refusal !== undefined && (
          <div className="basis-full">
            <ErrorSummary
              title={refusal.title}
              message={undefined}
              errors={refusal.errors}
              formId={formId}
            />
          </div>
        )}
        {fields.map((field) => (
          <FilterControl
            key={field.kind === 'period' ? field.from.name : field.name}
            field={field}
          />
        ))}
        <Button type="submit" label={applyLabel} />
        {resetLabel !== undefined && <LinkButton href={path} label={resetLabel} />}
      </NextForm>
    </FormContext>
  );
}
