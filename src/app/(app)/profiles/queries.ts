import 'server-only';

import { getParam } from '@/lib/params';
import { listProfiles } from '@/lib/sensitivity';

import type { ProfilesQuery } from './schema';
import type { Database } from '@/lib/db';
import type { ProfileFilter, ProfileLine, ProfileListing } from '@/lib/sensitivity';

/** A player or a type that the filter offers: its identifier and its name. */
export type FilterOption = Readonly<{ id: string; name: string }>;

/** What the profile list shows: the filter applied, the listing it gives, the options of the filters and the owner's zone. */
export type ProfilesScreen = Readonly<{
  /** The filter applied: the address's, without a player or a type that no profile names. */
  query: ProfilesQuery;
  listing: ProfileListing;
  /** Every player that has a profile, in the order of the list, by name. */
  players: readonly FilterOption[];
  /** Every type that has a profile, by name. */
  types: readonly FilterOption[];
  zone: string;
}>;

// The order of the names of the types, as a person reads them.
const NAME_ORDER = new Intl.Collator('en-US');

/** The distinct options of `lines` that `optionOf` gives, in the order of their first line. */
function distinct(
  lines: readonly ProfileLine[],
  optionOf: (line: ProfileLine) => FilterOption,
): readonly FilterOption[] {
  const options = new Map(lines.map((line) => optionOf(line)).map((option) => [option.id, option]));
  return [...options.values()];
}

/** The identifier `id` when an option of `options` has it, null otherwise. */
const listed = (options: readonly FilterOption[], id: string | null): string | null =>
  options.find((option) => option.id === id)?.id ?? null;

/** The filter of the listing that `query` asks for. */
function filterOf({ verdict, playerId, eventTypeId }: ProfilesQuery): ProfileFilter {
  return {
    ...(verdict !== null && { verdict }),
    ...(playerId !== null && { playerId }),
    ...(eventTypeId !== null && { eventTypeId }),
  };
}

/**
 * The profile list that `asked` filters (IHM-49, SEN-37, SEN-41, CL-IHM-25): the options of
 * the player and type filters, read from every profile, whatever the filter, so that the
 * filter never hides a choice; the filter applied, without a player or a type that no
 * profile names, which applies no filter; and the listing, with the total, the evaluated
 * pairs, the verdicts chance alone would produce and the last parameter change, read a
 * second time only when a filter applies.
 */
export async function readProfilesScreen(
  db: Database,
  asked: ProfilesQuery,
): Promise<ProfilesScreen> {
  const [every, zone] = await Promise.all([listProfiles(db, {}), getParam(db, 'display.timeZone')]);
  const players = distinct(every.profiles, (line) => ({
    id: line.playerId,
    name: line.playerName,
  }));
  const types = distinct(every.profiles, (line) => ({
    id: line.eventTypeId,
    name: line.typeName,
  })).toSorted((left, right) => NAME_ORDER.compare(left.name, right.name));
  const query: ProfilesQuery = {
    verdict: asked.verdict,
    playerId: listed(players, asked.playerId),
    eventTypeId: listed(types, asked.eventTypeId),
  };
  const filter = filterOf(query);
  const listing = Object.keys(filter).length === 0 ? every : await listProfiles(db, filter);
  return { query, listing, players, types, zone };
}
