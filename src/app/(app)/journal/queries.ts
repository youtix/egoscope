import 'server-only';

import { notFound } from 'next/navigation';

import { entryById, list } from '@/lib/journal';
import { getParam } from '@/lib/params';
import { periodInstants } from '@/lib/time';

import { identifierOf, listedCategories, PARAMS, readAddress, TICKED } from './schema';

import type { AddressParams, JournalAddress } from './schema';
import type { Database } from '@/lib/db';
import type { Lot } from '@/lib/env';
import type { JournalCursor, JournalEntryCategory, JournalEntryView } from '@/lib/journal';

/** One item of the list: an entry, or the runs of one pass shown together (TRV-26). */
export type JournalItem =
  | Readonly<{ kind: 'entry'; entry: JournalEntryView }>
  | Readonly<{ kind: 'pass'; passId: string; runs: readonly JournalEntryView[] }>;

/** The list of the journal: the filter that the address asks for and the page it gives. */
export type JournalListScreen = Readonly<{
  kind: 'list';
  /** The owner's zone, in which the instants are written and the period's days are read. */
  zone: string;
  /** The categories that the filter offers. */
  categories: readonly JournalEntryCategory[];
  address: JournalAddress;
  items: readonly JournalItem[];
  /** How many entries the page shows, the runs of its passes included. */
  shownCount: number;
  /** Where the next page starts, when one follows. */
  next: JournalCursor | null;
}>;

/** One entry of the journal, the target of IHM-51's links, and whether its details are shown. */
export type JournalEntryScreen = Readonly<{
  kind: 'entry';
  zone: string;
  entry: JournalEntryView;
  details: boolean;
}>;

/** What the screen shows: the list, or one entry. */
export type JournalScreen = JournalListScreen | JournalEntryScreen;

/**
 * The items of a page, newest first: each entry on its own, but the runs of one pass
 * together, as one item at the place of its newest run, in the order they ran (TRV-26).
 * A pass that the end of the page cuts shows its other runs on the next page.
 */
export function itemsOf(entries: readonly JournalEntryView[]): readonly JournalItem[] {
  const items: JournalItem[] = [];
  const passes = new Map<string, JournalEntryView[]>();
  for (const entry of entries) {
    const runs = entry.passId === null ? undefined : passes.get(entry.passId);
    if (runs !== undefined) {
      runs.unshift(entry);
    } else if (entry.passId === null) {
      items.push({ kind: 'entry', entry });
    } else {
      const first = [entry];
      passes.set(entry.passId, first);
      items.push({ kind: 'pass', passId: entry.passId, runs: first });
    }
  }
  return items;
}

/**
 * The entry that the address names; an identifier that names none answers as "This item no
 * longer exists" (CL-IHM-19).
 */
async function readEntry(
  db: Database,
  params: AddressParams,
  zone: string,
): Promise<JournalScreen> {
  const id = identifierOf(String(params[PARAMS.entry]));
  const areDetailsShown = params[PARAMS.details] === TICKED;
  const entry =
    id === null
      ? null
      : await entryById(db, { id, timeZone: zone, withTechnicalDetails: areDetailsShown });
  if (entry === null) {
    notFound();
  }
  return { kind: 'entry', zone, entry, details: areDetailsShown };
}

/**
 * What /journal shows for the address `params` (IHM-38, IHM-51): one entry when it names
 * one, or the page of entries that its filter and cursor ask for, newest first, in pages of
 * `display.listPageSize`, filtered by a category of the list of `lot` and by the owner's
 * days of a period in `display.timeZone`, their texts built at display (TRV-42,
 * CL-TRV-10), with their technical details when asked for (TRV-44). An entry that does not
 * exist is not found (CL-IHM-19).
 */
export async function readJournalScreen(
  db: Database,
  params: AddressParams,
  lot: Lot,
): Promise<JournalScreen> {
  const zone = await getParam(db, 'display.timeZone');
  if (params[PARAMS.entry] !== undefined) {
    return readEntry(db, params, zone);
  }
  const categories = listedCategories(lot);
  const address = readAddress(params, categories);
  const page = await list(db, {
    timeZone: zone,
    pageSize: await getParam(db, 'display.listPageSize'),
    ...(address.category !== null && { categories: [address.category] }),
    period: periodInstants(address.period, zone),
    ...(address.after !== null && { after: address.after }),
    withTechnicalDetails: address.values.details,
  });
  return {
    kind: 'list',
    zone,
    categories,
    address,
    items: itemsOf(page.entries),
    shownCount: page.entries.length,
    next: page.next,
  };
}
