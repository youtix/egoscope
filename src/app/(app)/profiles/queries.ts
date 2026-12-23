import 'server-only';

import { getParam } from '@/lib/params';
import { listProfiles } from '@/lib/sensitivity';

import { FIRST_PAGE } from './schema';

import type { ProfilesQuery } from './schema';
import type { Database } from '@/lib/db';
import type { ProfileFilter, ProfileLine, ProfileListing } from '@/lib/sensitivity';

/** A player or a type that the filter offers: its identifier and its name. */
export type FilterOption = Readonly<{ id: string; name: string }>;

/** What the profile list shows: the filter applied, the listing it gives, the page served, the options of the filters and the owner's zone. */
export type ProfilesScreen = Readonly<{
  /** The filter applied, the address's without a player or a type that no profile names, and the page served. */
  query: ProfilesQuery;
  /** Every profile that the filter keeps, with what the summary and the calculation facts say of the whole list. */
  listing: ProfileListing;
  /** The profiles of the page served, among those that the filter keeps. */
  lines: readonly ProfileLine[];
  /** Whether a later page holds a profile. */
  hasNextPage: boolean;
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
 * The slice of `size` profiles that the page `asked` of `profiles` holds, or the last page
 * when `asked` is past it; an empty list has one page, the first.
 */
function sliceOf(
  profiles: readonly ProfileLine[],
  asked: number,
  size: number,
): Readonly<{ page: number; lines: readonly ProfileLine[]; hasNextPage: boolean }> {
  const lastPage = Math.max(FIRST_PAGE, Math.ceil(profiles.length / size));
  const page = Math.min(asked, lastPage);
  const start = (page - FIRST_PAGE) * size;
  return { page, lines: profiles.slice(start, start + size), hasNextPage: page < lastPage };
}

/**
 * The profile list that `asked` filters (IHM-49, SEN-37, SEN-41, CL-IHM-25): the options of
 * the player and type filters, read from every profile, whatever the filter, so that the
 * filter never hides a choice; the filter applied, without a player or a type that no
 * profile names, which applies no filter; and the listing, with the total, the evaluated
 * pairs, the verdicts chance alone would produce and the last parameter change, read a
 * second time only when a filter applies; and, of the profiles that the filter keeps, the
 * page asked for, `display.listPageSize` at a time (IHM-18), a page past the last serving
 * the last.
 */
export async function readProfilesScreen(
  db: Database,
  asked: ProfilesQuery,
): Promise<ProfilesScreen> {
  const [every, zone, pageSize] = await Promise.all([
    listProfiles(db, {}),
    getParam(db, 'display.timeZone'),
    getParam(db, 'display.listPageSize'),
  ]);
  const players = distinct(every.profiles, (line) => ({
    id: line.playerId,
    name: line.playerName,
  }));
  const types = distinct(every.profiles, (line) => ({
    id: line.eventTypeId,
    name: line.typeName,
  })).toSorted((left, right) => NAME_ORDER.compare(left.name, right.name));
  const applied: ProfilesQuery = {
    verdict: asked.verdict,
    playerId: listed(players, asked.playerId),
    eventTypeId: listed(types, asked.eventTypeId),
    page: asked.page,
  };
  const filter = filterOf(applied);
  const listing = Object.keys(filter).length === 0 ? every : await listProfiles(db, filter);
  const { page, lines, hasNextPage } = sliceOf(listing.profiles, applied.page, pageSize);
  const query = { ...applied, page };
  return { query, listing, lines, hasNextPage, players, types, zone };
}
