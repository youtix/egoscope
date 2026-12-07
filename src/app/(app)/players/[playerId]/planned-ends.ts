import { io } from 'next/cache';

import { get, requestsOfPlayer } from '@/lib/backtests';
import { now } from '@/lib/time';

import type { RequestDetail } from '@/lib/backtests';
import type { Database } from '@/lib/db';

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
