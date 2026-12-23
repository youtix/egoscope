import { cache } from 'react';

import { coverage, coverageWarning, plannedEnds } from '@/lib/backtests';
import { getDb, isUuid } from '@/lib/db';
import { remainingRefusalSum } from '@/lib/imports';
import { getParam } from '@/lib/params';
import { get as getPlayer } from '@/lib/players';
import { getProfile } from '@/lib/sensitivity';
import { getType } from '@/lib/taxonomy';
import { formatZoneStatement } from '@/lib/time';

import type { CoverageWarningKind } from '@/lib/backtests';
import type { Database } from '@/lib/db';
import type { ProfileDetail } from '@/lib/sensitivity';

/**
 * What the summary of a profile detail reads (IHM-24, SEN-39, SEN-46, CL-SEN-21,
 * CL-SEN-22): the player's default-view profile of the type, his name and the type's,
 * the coverage warning of his profile, the sum of his remaining refusals over all his
 * requests, and the case number under which a proportion is written as counts.
 */
export type ProfileScreen = Readonly<{
  profile: ProfileDetail;
  playerName: string;
  typeName: string;
  coverageWarning: CoverageWarningKind | null;
  remainingRefusals: number;
  countsBelowCases: number;
}>;

/** The database of the request and the owner's zone, read once for the header and the summary (IHM-14, CL-IHM-04). */
export const screenContext = cache(async (): Promise<Readonly<{ db: Database; zone: string }>> => {
  const database = await getDb();
  if (!database.ok) {
    throw new Error(`The profile detail cannot reach the database: ${database.error.kind}.`);
  }
  return { db: database.db, zone: await getParam(database.db, 'display.timeZone') };
});

/** The statement at the top of the profile detail of the zone its dates are written in, "Times in Paris time" (CL-IHM-04). */
export async function profileZoneStatement(): Promise<string> {
  const { zone } = await screenContext();
  return formatZoneStatement(zone);
}

/**
 * The summary of the profile that the address names, or null when it names none (IHM-24,
 * SEN-46, CL-IHM-19, CL-SEN-22): a player identifier that is no uuid, which would make
 * Postgres throw, a player or a type that does not exist, or a pair without a profile.
 * The coverage warnings come from the backtests and the refusals from the imports, read
 * here and never stored, since the sensitivity module cannot read them (SS-3). Cached
 * for the request, so that the summary and the cases block share one read.
 */
export const profileScreen = cache(
  async (db: Database, playerId: string, typeId: string): Promise<ProfileScreen | null> => {
    if (!isUuid(playerId)) {
      return null;
    }
    const player = await getPlayer(db, playerId);
    if (player === null) {
      return null;
    }
    const type = await getType(db, typeId);
    if (type === null) {
      return null;
    }
    const profile = await getProfile(db, { playerId: player.id, eventTypeId: type.id });
    if (profile === null) {
      return null;
    }
    const [covered, planned, remainingRefusals, countsBelowCases] = await Promise.all([
      coverage(db, player.id),
      plannedEnds(db, player.id),
      remainingRefusalSum(db, player.id),
      getParam(db, 'sensitivity.countsBelowCases'),
    ]);
    const entry = covered.find(({ eventTypeId }) => eventTypeId === type.id);
    return {
      profile,
      playerName: player.displayName,
      typeName: type.sheet.name,
      coverageWarning: coverageWarning(entry, planned.get(type.id)),
      remainingRefusals,
      countsBelowCases,
    };
  },
);
