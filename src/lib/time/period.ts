import { compareIsoDates, parseIsoDate } from './calendar-date';
import { endOfLocalDay, startOfLocalDay } from './zones';

import type { IsoDate, TimeParseError } from './calendar-date';
import type { EpochMs } from './instant';

/** A search parameter as Next.js gives it: absent, written once, or repeated. */
type SearchValue = string | readonly string[] | undefined;

/** The two dates of a period, as the address gives them. */
export type PeriodParams = Readonly<{ from?: SearchValue; to?: SearchValue }>;

/** A run of whole days, both included, each bound open when null. */
export type DatePeriod = Readonly<{ from: IsoDate | null; to: IsoDate | null }>;

/** Why the end of a period was refused although it is a date: it comes before the start. */
type BeforeStart = Readonly<{ kind: 'before_start' }>;

/** What was refused, field by field: either bound, or both at once. */
export type PeriodError = Readonly<{ from?: TimeParseError; to?: TimeParseError | BeforeStart }>;

export type PeriodResult =
  Readonly<{ ok: true; period: DatePeriod }> | Readonly<{ ok: false; error: PeriodError }>;

/** A period as instants: from its first instant, included, to its end, excluded; null when open. */
export type InstantPeriod = Readonly<{ from: EpochMs | null; to: EpochMs | null }>;

type BoundResult =
  Readonly<{ ok: true; on: IsoDate | null }> | Readonly<{ ok: false; error: TimeParseError }>;

const OPEN_BOUND: BoundResult = { ok: true, on: null };
const REPEATED: BoundResult = { ok: false, error: { kind: 'malformed' } };
const BEFORE_START: PeriodError = { to: { kind: 'before_start' } };

/** One bound: open when absent or empty, refused when repeated, otherwise read as a date. */
function parseBound(value: SearchValue): BoundResult {
  if (value === undefined || value === '') {
    return OPEN_BOUND;
  }
  if (typeof value !== 'string') {
    return REPEATED;
  }
  return parseIsoDate(value);
}

/**
 * Reads the two dates of a period that a screen filters by, its `from` and `to`
 * parameters, each a calendar date of the owner's days, both included (TRV-72),
 * as the journal (IHM-38), the alerts (IHM-33), the collection runs (COL-49) and
 * the detection journal (DET-56) filter them. A date field sends `YYYY-MM-DD`
 * whatever the device shows, or an empty value when it is empty or incomplete,
 * which leaves its bound open; an address written by hand can hold anything, a
 * repeated parameter included, which this refuses field by field, as values the
 * screen writes in its own words: a bound that is no date, and an end before the
 * start. The two bounds may be the same day.
 */
export function parsePeriod(params: PeriodParams): PeriodResult {
  const from = parseBound(params.from);
  const to = parseBound(params.to);
  if (!from.ok || !to.ok) {
    return {
      ok: false,
      error: { ...(!from.ok && { from: from.error }), ...(!to.ok && { to: to.error }) },
    };
  }
  if (from.on !== null && to.on !== null && compareIsoDates(to.on, from.on) < 0) {
    return { ok: false, error: BEFORE_START };
  }
  return { ok: true, period: { from: from.on, to: to.on } };
}

/**
 * The instants of a period of the owner's days in `zone`, the `display.timeZone`
 * setting that the caller reads: from the first instant of its first day,
 * included, to the end of its last day, excluded, so that a day of clock change
 * counts its 23 or 25 hours and no fixed offset is assumed (TRV-70, TRV-72). An
 * open bound stays null. This is the half-open range that the readers of the
 * journal and of the collection runs take.
 */
export function periodInstants(period: DatePeriod, zone: string): InstantPeriod {
  return {
    from: period.from === null ? null : startOfLocalDay(period.from, zone),
    to: period.to === null ? null : endOfLocalDay(period.to, zone),
  };
}
