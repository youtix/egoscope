import 'server-only';

import { runs, sources } from '@/lib/collection';
import { getDb } from '@/lib/db';
import { getParam } from '@/lib/params';
import { periodInstants } from '@/lib/time';

import { readAddress, WITH_CATCH_UP } from './address';

import type { AddressParams, JournalAddress, OriginChoice } from './address';
import type { CollectionRun } from '@/lib/collection';
import type { Database } from '@/lib/db';

/** A source that the filter offers, withdrawn ones included, and that the entries name. */
export type SourceOption = Readonly<{ id: number; outletName: string }>;

/** What the journal shows: the filter that the address asks for and the slice of entries it gives. */
export type JournalScreen = Readonly<{
  /** The owner's zone, in which the instants are written and the period's days are read. */
  zone: string;
  /** Every source, by outlet name. */
  sources: readonly SourceOption[];
  address: JournalAddress;
  /** The entries of the slice, newest first. */
  entries: readonly CollectionRun[];
  hasNextPage: boolean;
}>;

/**
 * Whether the origin filter keeps `entry` (CL-COL-07): every entry when no origin is
 * chosen, those marked with catch-up for the mark, those of the chosen origin otherwise.
 */
export function isKeptByOrigin(entry: CollectionRun, origin: OriginChoice | null): boolean {
  if (origin === null) {
    return true;
  }
  return origin === WITH_CATCH_UP ? entry.withCatchUp : entry.origin === origin;
}

/** Newest start first, and of runs started at one instant the later run first (COL-49). */
export function newestFirst(left: CollectionRun, right: CollectionRun): number {
  const byStart = right.startedAt - left.startedAt;
  return byStart === 0 ? right.taskRunId - left.taskRunId : byStart;
}

/**
 * The collection journal that the address `params` asks for (COL-48, COL-49, CL-COL-07,
 * IHM-18): the started runs that read the chosen source and started on the owner's days of
 * the period in `display.timeZone`, of the chosen origin or marked with catch-up, newest
 * first, in slices of `display.listPageSize` cut after every filter. A refused value of the
 * address is left out of the filter.
 */
export async function readJournalScreen(
  db: Database,
  params: AddressParams,
): Promise<JournalScreen> {
  const zone = await getParam(db, 'display.timeZone');
  const pageSize = await getParam(db, 'display.listPageSize');
  const overviews = await sources(db);
  const options = overviews.map(({ source }) => ({ id: source.id, outletName: source.outletName }));
  const address = readAddress(
    params,
    options.map((option) => option.id),
  );
  const { from, to } = periodInstants(address.period, zone);
  const entries = await runs(db, {
    ...(address.sourceId !== null && { pressSourceId: address.sourceId }),
    ...(from !== null && { from }),
    ...(to !== null && { to }),
  });
  const kept = entries
    .filter((entry) => isKeptByOrigin(entry, address.origin))
    .toSorted(newestFirst);
  const start = (address.page - 1) * pageSize;
  return {
    zone,
    sources: options,
    address,
    entries: kept.slice(start, start + pageSize),
    hasNextPage: kept.length > start + pageSize,
  };
}

/**
 * The collection journal that the address `params` asks for, read from the application's
 * database (COL-49). A server without a database is a deployment fault, which the error
 * screen shows.
 */
export async function collectionJournal(params: AddressParams): Promise<JournalScreen> {
  const database = await getDb();
  if (!database.ok) {
    throw new Error(`The server cannot read the collection journal: ${database.error.kind}.`);
  }
  return readJournalScreen(database.db, params);
}
