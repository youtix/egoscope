import 'server-only';

import { list } from '@/lib/alerts';
import { getDb } from '@/lib/db';
import { getParam } from '@/lib/params';
import { periodInstants } from '@/lib/time';

import { readAddress } from './schema';

import type { AddressParams, AlertsAddress, AlertsQuery } from './schema';
import type { AlertHistory, AlertSheetFilters } from '@/lib/alerts';
import type { Database } from '@/lib/db';

/** A player or a type that the filter offers: its identifier and its name. */
export type FilterOption = Readonly<{ id: string; name: string }>;

/** What the alert history shows: its sheets, the filters applied to them, the options of the filters and the owner's zone. */
export type AlertsScreen = Readonly<{
  /** The address, its filters without a player or a type that no sheet names. */
  address: AlertsAddress;
  /** Whether a filter applies. */
  isFiltered: boolean;
  /** The sheets that the filters keep, in the three sections and the order of the read. */
  history: AlertHistory;
  /** How many sheets the history holds, whatever the filters. */
  total: number;
  /** Every player that a sheet names, by name. */
  players: readonly FilterOption[];
  /** Every type that a section of a sheet names, by name. */
  types: readonly FilterOption[];
  zone: string;
}>;

// The order of the names of the players and of the types, as a person reads them.
const NAME_ORDER = new Intl.Collator('en-US');

/** The distinct options of `options`, by name. */
function distinct(options: readonly FilterOption[]): readonly FilterOption[] {
  const byId = new Map(options.map((option) => [option.id, option]));
  return [...byId.values()].toSorted((left, right) => NAME_ORDER.compare(left.name, right.name));
}

/** The identifier `id` when an option of `options` has it, null otherwise. */
const listed = (options: readonly FilterOption[], id: string | null): string | null =>
  options.find((option) => option.id === id)?.id ?? null;

/** The filters of the read that `query` asks for, its days as those of the owner in `zone`. */
function filtersOf(
  { playerId, eventTypeId, verdict, period, lateOnly }: AlertsQuery,
  zone: string,
): AlertSheetFilters {
  return {
    ...(playerId !== null && { playerId }),
    ...(eventTypeId !== null && { eventTypeId }),
    ...(verdict !== null && { verdict }),
    ...((period.from !== null || period.to !== null) && { period: periodInstants(period, zone) }),
    ...(lateOnly && { lateOnly }),
  };
}

/**
 * The alert history that `asked` filters (ALE-28, IHM-33, IHM-49): the total and the
 * options of the player and type filters, read from every sheet, whatever the filters, so
 * that a filter never hides a choice; the filters applied, without a player or a type that
 * no sheet names, which applies none; and the sheets they keep, read a second time only
 * when a filter applies, in the order of the read (CL-IHM-22, CL-IHM-27).
 */
export async function readAlertsScreen(db: Database, asked: AlertsAddress): Promise<AlertsScreen> {
  const [every, zone] = await Promise.all([list(db), getParam(db, 'display.timeZone')]);
  const lines = [...every.open, ...every.closed, ...every.canceled];
  const players = distinct(
    lines.map(({ player }) => ({ id: player.id, name: player.displayName })),
  );
  const types = distinct(lines.flatMap(({ eventTypes }) => eventTypes));
  const query: AlertsQuery = {
    ...asked.query,
    playerId: listed(players, asked.query.playerId),
    eventTypeId: listed(types, asked.query.eventTypeId),
  };
  const filters = filtersOf(query, zone);
  const isFiltered = Object.keys(filters).length > 0;
  return {
    address: { ...asked, query },
    isFiltered,
    history: isFiltered ? await list(db, filters) : every,
    total: lines.length,
    players,
    types,
    zone,
  };
}

/**
 * The alert history that the address `params` asks for. A server without a database is a
 * deployment fault, which the error screen shows.
 */
export async function readAlerts(params: AddressParams): Promise<AlertsScreen> {
  const database = await getDb();
  if (!database.ok) {
    throw new Error(`The server cannot read the alert history: ${database.error.kind}.`);
  }
  return readAlertsScreen(database.db, readAddress(params));
}
