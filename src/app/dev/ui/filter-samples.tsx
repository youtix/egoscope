'use client';

import { useSearchParams } from 'next/navigation';

import { parsePeriod } from '@/lib/time';
import { FilterForm } from '@/lib/ui';

import type { PeriodError } from '@/lib/time';
import type { FieldErrors } from '@/lib/ui';
import type { ReactNode } from 'react';

// The parameters of the sample, out of the way of the other samples' `state`, `q`
// and `closedState`.
const PARAMS = { source: 'source', title: 'title', from: 'from', to: 'to', late: 'late' } as const;

// The parameters of the sample with glossary terms, out of the way of all the others.
const TERM_PARAMS = { confidence: 'confidence', fragile: 'fragile' } as const;

// What a ticked mark sends.
const TICKED = 'on';

const CONFIDENCE_LEVELS = [
  { value: '', label: 'Every confidence' },
  { value: 'high', label: 'High' },
  { value: 'low', label: 'Low' },
];

const SOURCES = [
  { value: '', label: 'Every source' },
  { value: 'north-coast', label: 'North Coast Wire' },
  { value: 'evening-courier', label: 'Evening Courier' },
];

/** Why a date of the period was refused. */
type DateRefusal = NonNullable<PeriodError['to']>['kind'];

/** The sample's own sentence for each refusal of a date of its period. */
function dateError(kind: DateRefusal): string {
  switch (kind) {
    case 'malformed': {
      return 'Enter the date in full, or leave it empty.';
    }
    case 'nonexistent': {
      return 'Enter a date that exists on the calendar.';
    }
    case 'before_start': {
      return 'Choose an end date on or after the start date.';
    }
  }
}

/** The error of each date of the period that the sample refused, in its own words. */
function periodErrors(error: PeriodError): FieldErrors {
  return {
    ...(error.from !== undefined && { [PARAMS.from]: dateError(error.from.kind) }),
    ...(error.to !== undefined && { [PARAMS.to]: dateError(error.to.kind) }),
  };
}

/**
 * A filter of sample runs on the gallery's own address, with a field of each
 * kind: it shows the values that the address applies, refuses a period that the
 * time module cannot read, and offers the way back while a value applies.
 */
export function FilterSample(): ReactNode {
  const params = useSearchParams();
  const values = {
    source: params.get(PARAMS.source) ?? '',
    title: params.get(PARAMS.title) ?? '',
    from: params.get(PARAMS.from) ?? '',
    to: params.get(PARAMS.to) ?? '',
    late: params.get(PARAMS.late) ?? '',
  };
  const period = parsePeriod({ from: values.from, to: values.to });
  const isFiltered = Object.values(values).some((value) => value !== '');
  return (
    <FilterForm
      label="Sample runs"
      path="/dev/ui"
      fields={[
        {
          kind: 'choice',
          name: PARAMS.source,
          label: 'Source',
          options: SOURCES,
          value: values.source,
        },
        { kind: 'search', name: PARAMS.title, label: 'Title contains', value: values.title },
        {
          kind: 'period',
          legend: 'Period',
          hint: 'Days in Paris time',
          from: { name: PARAMS.from, label: 'Start date', value: values.from },
          to: { name: PARAMS.to, label: 'End date', value: values.to },
        },
        {
          kind: 'flag',
          name: PARAMS.late,
          label: 'Late runs only',
          checked: values.late === TICKED,
        },
      ]}
      applyLabel="Apply the filters"
      {...(isFiltered ? { resetLabel: 'Clear the filters' } : {})}
      {...(period.ok
        ? {}
        : {
            refusal: { title: 'The filters were not applied', errors: periodErrors(period.error) },
          })}
    />
  );
}

/**
 * A filter of sample cases on the gallery's own address, whose two labels are the
 * first of their glossary terms on the gallery, so that each opens its definition:
 * it shows the values that the address applies.
 */
export function TermFilterSample(): ReactNode {
  const params = useSearchParams();
  return (
    <FilterForm
      label="Sample cases"
      path="/dev/ui"
      fields={[
        {
          kind: 'choice',
          name: TERM_PARAMS.confidence,
          label: 'Detection confidence',
          term: 'detectionConfidence',
          options: CONFIDENCE_LEVELS,
          value: params.get(TERM_PARAMS.confidence) ?? '',
        },
        {
          kind: 'flag',
          name: TERM_PARAMS.fragile,
          label: 'Fragile',
          term: 'fragileVerdict',
          checked: params.get(TERM_PARAMS.fragile) === TICKED,
        },
      ]}
      applyLabel="Apply"
    />
  );
}
