import { parsePeriod } from '@/lib/time';
import { periodErrorSentence } from '@/lib/wording';

import type { DatePeriod, PeriodError } from '@/lib/time';
import type { Route } from 'next';

/** The names of the screen's address parameters: the two days of the period and the page. */
export const PARAMS = { from: 'from', to: 'to', page: 'page' } as const;

/** The first page of the list, which an address without a readable page shows. */
export const FIRST_PAGE = 1;

/** The screen's address parameters, as Next.js gives them. */
export type AddressParams = Readonly<Record<string, string | string[] | undefined>>;

/** The two days of the period as the address wrote them, which the filter form shows. */
export type PeriodValues = Readonly<{ from: string; to: string }>;

/** What the address asks for: the period that applies, both bounds open when refused, the page, and why each refused day was refused. */
export type JournalAddress = Readonly<{
  values: PeriodValues;
  period: DatePeriod;
  page: number;
  errors: Readonly<Record<string, string>>;
}>;

const OPEN_PERIOD: DatePeriod = { from: null, to: null };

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

/** The page that the address names: a whole number of at least 1, else the first page. */
function pageOf(text: string): number {
  const page = Number(text);
  return Number.isSafeInteger(page) && page >= FIRST_PAGE ? page : FIRST_PAGE;
}

/**
 * The period and the page that the address asks for (DET-56, IHM-18, IHM-49): the owner's
 * days of the period, both included, each bound open when left empty, and refused with its
 * field's sentence when it cannot be read or ends before it starts, in which case no day
 * applies; the page, the first one when it is not a whole number of at least 1.
 */
export function readAddress(params: AddressParams): JournalAddress {
  const values = { from: single(params[PARAMS.from]), to: single(params[PARAMS.to]) };
  const period = parsePeriod({ from: params[PARAMS.from], to: params[PARAMS.to] });
  return {
    values,
    period: period.ok ? period.period : OPEN_PERIOD,
    page: pageOf(single(params[PARAMS.page])),
    errors: period.ok ? {} : periodErrors(period.error),
  };
}

/** The address of the page `page` of the journal, with the period as the address wrote it. */
export function pageHref(values: PeriodValues, page: number): Route {
  const params = new URLSearchParams([
    [PARAMS.from, values.from],
    [PARAMS.to, values.to],
    [PARAMS.page, String(page)],
  ]);
  return `/collection/detection-journal?${params.toString()}`;
}
