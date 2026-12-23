import { cache } from 'react';

import { coverage, coverageWarning, plannedEnds } from '@/lib/backtests';
import { getDb } from '@/lib/db';
import { getParam } from '@/lib/params';
import { get as getPlayer } from '@/lib/players';
import { getTrend, listProfiles } from '@/lib/sensitivity';
import { getType } from '@/lib/taxonomy';
import { formatZoneStatement } from '@/lib/time';

import type { Database } from '@/lib/db';
import type { TrendDetail } from '@/lib/sensitivity';
import type { TypeDetail } from '@/lib/taxonomy';

/**
 * What the screen shows of a type's general trend (SEN-28, SEN-46, CL-SEN-21): the trend in
 * the default view; the names of the players with a default-view profile of the type, by
 * their identifiers; how many of them have an incomplete profile, null for a type whose
 * coverage nothing reads; and the case number under which a proportion is written as counts.
 */
export type ShownTrend = Readonly<{
  trend: TrendDetail;
  playerNames: ReadonlyMap<string, string>;
  incompleteProfileCount: number | null;
  countsBelowCases: number;
}>;

/** The type that the address names and its general trend, null while the type has none. */
export type TrendScreen = Readonly<{ type: TypeDetail; shown: ShownTrend | null }>;

/** The database of the request and the owner's zone, read once for the header and the blocks (IHM-14, CL-IHM-04). */
export const screenContext = cache(async (): Promise<Readonly<{ db: Database; zone: string }>> => {
  const database = await getDb();
  if (!database.ok) {
    throw new Error(`The general trend cannot reach the database: ${database.error.kind}.`);
  }
  return { db: database.db, zone: await getParam(database.db, 'display.timeZone') };
});

/** The statement at the top of the screen of the zone its dates are written in, "Times in Paris time" (CL-IHM-04). */
export async function trendZoneStatement(): Promise<string> {
  const { zone } = await screenContext();
  return formatZoneStatement(zone);
}

/** Whether the coverage of the player for the type makes his profile incomplete (SEN-46, CL-SEN-30). */
async function isProfileIncomplete(
  db: Database,
  playerId: string,
  eventTypeId: string,
): Promise<boolean> {
  const [covered, planned] = await Promise.all([coverage(db, playerId), plannedEnds(db, playerId)]);
  const entry = covered.find((candidate) => candidate.eventTypeId === eventTypeId);
  return coverageWarning(entry, planned.get(eventTypeId)) === 'incomplete_profile';
}

/**
 * How many of the players have an incomplete profile of the type, derived on read and never
 * stored (SEN-46, CL-SEN-30); null, with no coverage read, for a type that no backtest
 * covers any more or ever, a withdrawn or a calendar-derived one, whose count would read a
 * false 0 (CL-BKT-03).
 */
async function incompleteProfileCount(
  db: Database,
  type: TypeDetail,
  playerIds: readonly string[],
): Promise<number | null> {
  if (type.status !== 'validated' || type.calendarDerivation !== null) {
    return null;
  }
  const incomplete = await Promise.all(
    playerIds.map(async (playerId) => isProfileIncomplete(db, playerId, type.id)),
  );
  return incomplete.filter(Boolean).length;
}

/**
 * The type that the address names with its general trend, or null for an unknown type
 * (SEN-28, SEN-46, CL-IHM-19). The players counted are those with a default-view profile of
 * the type, archived ones included, since their cases stay in the trend. Their coverage
 * comes from the backtests, read here since the sensitivity module cannot read them. Cached
 * for the request, so that the summary and the cases block share one read.
 */
export const trendScreen = cache(
  async (db: Database, typeId: string): Promise<TrendScreen | null> => {
    const type = await getType(db, typeId);
    if (type === null) {
      return null;
    }
    const trend = await getTrend(db, { eventTypeId: type.id });
    if (trend === null) {
      return { type, shown: null };
    }
    const [{ profiles }, countsBelowCases] = await Promise.all([
      listProfiles(db, { eventTypeId: type.id }),
      getParam(db, 'sensitivity.countsBelowCases'),
    ]);
    const playerNames = new Map(profiles.map(({ playerId, playerName }) => [playerId, playerName]));
    return {
      type,
      shown: {
        trend,
        playerNames,
        incompleteProfileCount: await incompleteProfileCount(db, type, [...playerNames.keys()]),
        countsBelowCases,
      },
    };
  },
);

/**
 * The name of each player of `playerIds` (SEN-40): the one that `known` gives, and one read
 * for each player it leaves out, whose case stands before his first profile of the type.
 */
export async function namesOfPlayers(
  db: Database,
  known: ReadonlyMap<string, string>,
  playerIds: readonly string[],
): Promise<ReadonlyMap<string, string>> {
  const missing = [...new Set(playerIds)].filter((playerId) => !known.has(playerId));
  const players = await Promise.all(missing.map(async (playerId) => getPlayer(db, playerId)));
  return new Map([
    ...known,
    ...players.flatMap((player) =>
      player === null ? [] : [[player.id, player.displayName] as const],
    ),
  ]);
}
