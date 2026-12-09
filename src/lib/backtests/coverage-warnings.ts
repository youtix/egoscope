// The coverage warnings of a player's profile of a research type (SEN-46, BKT-06, TAX-24),
// derived on read and never stored, for every screen that shows a profile: the player
// page's profiles block and the profile detail each write the kind with its own words.
// Dates are calendar dates written YYYY-MM-DD, compared as written (CL-IMP-09).
import 'server-only';

import { io } from 'next/cache';

import { now } from '@/lib/time';

import { requestsOfPlayer } from './queries';
import { get } from './request-detail';

import type { TypeCoverageEntry } from './coverage';
import type { RequestDetail } from './request-detail';
import type { Database } from '@/lib/db';

/** A coverage warning of a profile, the glossary's `CoverageWarningKind` (SEN-46). */
export type CoverageWarningKind = 'type_not_covered' | 'incomplete_profile';

/**
 * Whether the coverage of an included type is incomplete (SEN-46, BKT-06, TAX-24,
 * CL-BKT-05, CL-BKT-07): covered only under sheet versions older than its latest
 * broadening; or the first day of his career that no counting period holds lies before a
 * covered period, a hole, or within what an imported request planned: a cut answer, a
 * type that the import left out or a part that a reduction took out. The days gone by
 * since the end of the last planned period are no gap (BKT-09).
 */
function isIncomplete(entry: TypeCoverageEntry, plannedEndOn: string | undefined): boolean {
  const { firstUncoveredOn } = entry;
  return (
    entry.isCoveredUnderEarlierVersion ||
    (firstUncoveredOn !== null &&
      (entry.coveredPeriods.some((period) => period.endOn >= firstUncoveredOn) ||
        (plannedEndOn !== undefined && plannedEndOn >= firstUncoveredOn)))
  );
}

/**
 * The coverage warning of a player's profile of a type (SEN-46, BKT-06, TAX-20, TAX-24):
 * "type not covered by the backtest" for a research type that his coverage does not
 * include, "incomplete profile" for an included one whose coverage has a gap, and none
 * for a complete one or a type that the coverage never lists, a calendar-derived one
 * (CL-JOU-23, CL-SEN-03). `entry` is his coverage of the type, `plannedEndOn` the last
 * day that his imported requests planned it to (`plannedEnds`), none when none planned it.
 */
export function coverageWarning(
  entry: TypeCoverageEntry | undefined,
  plannedEndOn: string | undefined,
): CoverageWarningKind | null {
  if (entry === undefined) {
    return null;
  }
  if (!entry.isIncluded) {
    return 'type_not_covered';
  }
  return isIncomplete(entry, plannedEndOn) ? 'incomplete_profile' : null;
}

/** The later of two ISO dates, which compare as written (CL-IMP-09). */
const later = (one: string, other: string): string => (other > one ? other : one);

/** The last day that each imported request planned its types to, the latest by type. */
function latestEnds(requests: readonly RequestDetail[]): ReadonlyMap<string, string> {
  const ends = new Map<string, string>();
  for (const { createdOn, types } of requests) {
    for (const { eventTypeId, periodEndOn } of types) {
      const end = later(periodEndOn, createdOn);
      ends.set(eventTypeId, later(ends.get(eventTypeId) ?? end, end));
    }
  }
  return ends;
}

/**
 * The last day that the player's imported requests planned each type to, by type, read now
 * (BKT-06, BKT-15, CL-BKT-07). Every planned type counts, a type that a reduction took out
 * of the prompt included; a period that a reduction brought back to a season's end counts
 * up to its request's creation day, since a planned period ends on the day of the creation
 * or of the last update and only a reduction sets an earlier one. A request to do, or
 * canceled without an import, planned nothing that an import left out.
 */
export async function plannedEnds(
  db: Database,
  playerId: string,
): Promise<ReadonlyMap<string, string>> {
  // The reads of the requests take the instant that their deadlines are read at.
  await io();
  const at = now();
  const requests = await requestsOfPlayer(db, playerId);
  const imported = requests.filter((request) => request.status === 'imported');
  const details = await Promise.all(imported.map(async (request) => get(db, request.id, at)));
  return latestEnds(details.filter((detail) => detail !== null));
}
