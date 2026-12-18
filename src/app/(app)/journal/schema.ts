import { JOURNAL_ENTRY_CATEGORIES } from '@/lib/journal';
import { paths } from '@/lib/navigation';
import { parsePeriod, parseTimestamp } from '@/lib/time';
import { periodErrorSentence, sentence } from '@/lib/wording';

import type { Lot } from '@/lib/env';
import type { JournalCursor, JournalEntryCategory } from '@/lib/journal';
import type { DatePeriod, PeriodError } from '@/lib/time';
import type { Route } from 'next';

/** The names of the screen's address parameters: the filter's fields, the page and one entry. */
export const PARAMS = {
  category: 'category',
  from: 'from',
  to: 'to',
  details: 'details',
  after: 'after',
  entry: 'entry',
} as const;

/** The value of the technical-details mark when it is ticked, as the filter form sends it. */
export const TICKED = 'on';

// The category that only Lot 2 writes: the Telegram messages (TEL-34).
const LOT_2_CATEGORY: JournalEntryCategory = 'telegram_message';
// An identifier as the database writes it, and the largest that an integer column holds.
const IDENTIFIER = /^[1-9]\d*$/u;
const LARGEST_IDENTIFIER = 2_147_483_647;
// What separates the instant of a page's cursor from its entry's identifier in the address.
const CURSOR_SEPARATOR = '_';

/** The screen's address parameters, as Next.js gives them. */
export type AddressParams = Readonly<Record<string, string | string[] | undefined>>;

/** What the filter form shows, as the owner wrote it in the address. */
export type FilterValues = Readonly<{
  category: string;
  from: string;
  to: string;
  details: boolean;
}>;

/** The filter that the address applies, its refused values left out, and why each was refused. */
export type JournalAddress = Readonly<{
  values: FilterValues;
  category: JournalEntryCategory | null;
  period: DatePeriod;
  after: JournalCursor | null;
  errors: Readonly<Record<string, string>>;
}>;

/**
 * The categories that the filter offers, in the order of the closed list (TRV-41, CL-TRV-25):
 * the Telegram messages only while Lot 2 is active (TEL-34).
 */
export function listedCategories(lot: Lot): readonly JournalEntryCategory[] {
  return JOURNAL_ENTRY_CATEGORIES.filter((category) => lot === 2 || category !== LOT_2_CATEGORY);
}

/** One value of the address: its text, or empty when it is missing or repeated. */
function single(value: string | string[] | undefined): string {
  return typeof value === 'string' ? value : '';
}

/** An identifier written in the address, or null when it is not one that the database can hold. */
export function identifierOf(text: string): number | null {
  const id = Number(text);
  return IDENTIFIER.test(text) && id <= LARGEST_IDENTIFIER ? id : null;
}

/** The address value of a page's cursor: its instant in ISO 8601, then its entry's identifier. */
export function cursorParam(cursor: JournalCursor): string {
  return `${new Date(cursor.occurredAt).toISOString()}${CURSOR_SEPARATOR}${String(cursor.id)}`;
}

/** The cursor that an address value names, or null when it names none. */
export function cursorOf(text: string): JournalCursor | null {
  const separator = text.lastIndexOf(CURSOR_SEPARATOR);
  const id = identifierOf(text.slice(separator + 1));
  const read = parseTimestamp(text.slice(0, Math.max(separator, 0)));
  return id === null || !read.ok || read.timestamp.kind !== 'instant'
    ? null
    : { occurredAt: read.timestamp.at, id };
}

/** The sentence of each refused day of a period, under the name of its field (IHM-49). */
function periodErrors(error: PeriodError): Record<string, string> {
  return {
    ...(error.from !== undefined && { [PARAMS.from]: periodErrorSentence(error.from.kind) }),
    ...(error.to !== undefined && { [PARAMS.to]: periodErrorSentence(error.to.kind) }),
  };
}

/**
 * The filter and the page that the address asks for (IHM-38): a category of `categories`,
 * the owner's days of the period, each bound open when left empty, the technical details
 * when their mark is ticked, and the page after a cursor. A category outside the list and
 * an unreadable day are refused with their field's error, and not applied; a page that
 * cannot be read gives the newest entries and says so.
 */
export function readAddress(
  params: AddressParams,
  categories: readonly JournalEntryCategory[],
): JournalAddress {
  const values = {
    category: single(params[PARAMS.category]),
    from: single(params[PARAMS.from]),
    to: single(params[PARAMS.to]),
    details: single(params[PARAMS.details]) === TICKED,
  };
  const category = categories.find((listed) => listed === values.category) ?? null;
  const period = parsePeriod({ from: values.from, to: values.to });
  const afterText = single(params[PARAMS.after]);
  const after = cursorOf(afterText);
  const errors = {
    ...(category === null &&
      values.category !== '' && {
        [PARAMS.category]: sentence('crossCutting.journalCategoryUnknown'),
      }),
    ...(!period.ok && periodErrors(period.error)),
    ...(after === null &&
      afterText !== '' && { [PARAMS.after]: sentence('crossCutting.journalPageUnreadable') }),
  };
  return {
    values,
    category,
    period: period.ok ? period.period : { from: null, to: null },
    after,
    errors,
  };
}

/** The address of the screen with the filter `values`, and the page after `after` when given. */
export function listHref(values: FilterValues, after?: JournalCursor): Route {
  const params = new URLSearchParams([
    [PARAMS.category, values.category],
    [PARAMS.from, values.from],
    [PARAMS.to, values.to],
    ...(values.details ? [[PARAMS.details, TICKED]] : []),
    ...(after === undefined ? [] : [[PARAMS.after, cursorParam(after)]]),
  ]);
  return `/journal?${params.toString()}`;
}

/** The address of one entry, with its technical details shown (IHM-51, TRV-44). */
export function entryDetailsHref(id: number): Route {
  const params = new URLSearchParams([
    [PARAMS.entry, String(id)],
    [PARAMS.details, TICKED],
  ]);
  return `/journal?${params.toString()}`;
}

/**
 * The download of the journal of `period`, both its days included, with the technical
 * details when they are shown (TRV-49, TRV-44); none while a day of the period is open,
 * since the export needs both.
 */
export function exportHref(
  period: DatePeriod,
  hasDetails: boolean,
): Route<`/api/exports/journal?${string}`> | null {
  if (period.from === null || period.to === null) {
    return null;
  }
  const params = new URLSearchParams({ from: period.from, to: period.to });
  if (hasDetails) {
    params.set(PARAMS.details, '1');
  }
  return `/api/exports/journal?${params.toString()}`;
}

/**
 * The path that the screen guards, which a login returns to (IHM-10): one entry's when the
 * address names a valid one, the journal's otherwise.
 */
export function guardedPath(params: AddressParams): Route {
  const id = identifierOf(single(params[PARAMS.entry]));
  return id === null ? paths.journal() : paths.journal(id);
}
