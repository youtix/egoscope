import { parsePeriod } from '@/lib/time';
import { periodErrorSentence, sentence } from '@/lib/wording';

import type { CollectionRunOrigin } from '@/lib/collection';
import type { DatePeriod, PeriodError } from '@/lib/time';
import type { Route } from 'next';

/** The names of the journal's address parameters: the fields of its filter and its page. */
export const PARAMS = {
  source: 'source',
  origin: 'origin',
  from: 'from',
  to: 'to',
  page: 'page',
} as const;

/** The choice of the origin filter that keeps the runs marked with catch-up (CL-COL-07). */
export const WITH_CATCH_UP = 'with_catch_up';

/** What the origin filter keeps: the runs of one origin, or those marked with catch-up (CL-COL-07). */
export type OriginChoice = CollectionRunOrigin | typeof WITH_CATCH_UP;

/** The choices of the origin filter, in the order it offers them: both origins, then the mark. */
export const ORIGIN_CHOICES: readonly OriginChoice[] = ['scheduled', 'on_demand', WITH_CATCH_UP];

/** The first page of the journal, the one shown when the address names none it can read. */
export const FIRST_PAGE = 1;

// A page number as the journal writes it: a whole number of at least 1, of six digits at most.
const PAGE_NUMBER = /^[1-9]\d{0,5}$/u;

/** The screen's address parameters, as Next.js gives them. */
export type AddressParams = Readonly<Record<string, string | string[] | undefined>>;

/** What the filter form shows, as the address wrote it. */
export type FilterValues = Readonly<{ source: string; origin: string; from: string; to: string }>;

/** The filter and the page that the address applies, its refused values left out, and why each was refused. */
export type JournalAddress = Readonly<{
  values: FilterValues;
  sourceId: number | null;
  origin: OriginChoice | null;
  period: DatePeriod;
  page: number;
  errors: Readonly<Record<string, string>>;
}>;

/** One value of the address: its text, or empty when it is missing or repeated. */
function single(value: string | string[] | undefined): string {
  return typeof value === 'string' ? value : '';
}

/** The sentence of each refused day of a period, under the name of its field (IHM-49). */
function periodErrors(error: PeriodError): Record<string, string> {
  return {
    ...(error.from !== undefined && { [PARAMS.from]: periodErrorSentence(error.from.kind) }),
    ...(error.to !== undefined && { [PARAMS.to]: periodErrorSentence(error.to.kind) }),
  };
}

/**
 * The filter and the page that the address asks for (COL-49, CL-COL-07, IHM-18): a source
 * among `sourceIds`, an origin or the catch-up mark, the owner's days of a period, each bound
 * open when left empty, and the page. A source or an origin that the filter does not offer
 * and an unreadable or repeated day are refused with their field's error, and not applied; a
 * page that is not a whole number of at least 1 gives the first one.
 */
export function readAddress(params: AddressParams, sourceIds: readonly number[]): JournalAddress {
  const values = {
    source: single(params[PARAMS.source]),
    origin: single(params[PARAMS.origin]),
    from: single(params[PARAMS.from]),
    to: single(params[PARAMS.to]),
  };
  const sourceId = sourceIds.find((id) => String(id) === values.source) ?? null;
  const origin = ORIGIN_CHOICES.find((choice) => choice === values.origin) ?? null;
  // The bounds as the address gives them, so that the shared reader refuses a repeated one.
  const period = parsePeriod({ from: params[PARAMS.from], to: params[PARAMS.to] });
  const pageText = single(params[PARAMS.page]);
  const errors = {
    ...(sourceId === null &&
      values.source !== '' && { [PARAMS.source]: sentence('collection.journalSourceUnknown') }),
    ...(origin === null &&
      values.origin !== '' && { [PARAMS.origin]: sentence('collection.journalOriginUnknown') }),
    ...(!period.ok && periodErrors(period.error)),
  };
  return {
    values,
    sourceId,
    origin,
    period: period.ok ? period.period : { from: null, to: null },
    page: PAGE_NUMBER.test(pageText) ? Number(pageText) : FIRST_PAGE,
    errors,
  };
}

/** The address of the journal with the filter `values`, at the page `page`. */
export function listHref(values: FilterValues, page: number): Route {
  const params = new URLSearchParams([
    [PARAMS.source, values.source],
    [PARAMS.origin, values.origin],
    [PARAMS.from, values.from],
    [PARAMS.to, values.to],
    [PARAMS.page, String(page)],
  ]);
  return `/collection/runs?${params.toString()}`;
}
