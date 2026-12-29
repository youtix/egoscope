import 'server-only';

import { and, desc, eq, sql } from 'drizzle-orm';

import { getDb, playerDirectoryEntries, playerDirectoryTeams } from '@/lib/db';
import { establishedMappings, pendingMappings, teams } from '@/lib/games';
import { sentence } from '@/lib/wording';

import type { Database } from '@/lib/db';
import type { Candidate, StoredCandidate } from '@/lib/games';

/** The names of the current teams, by identifier: a team without a current name is not there. */
type TeamNames = ReadonlyMap<number, string>;

/**
 * What the edit screen shows of a player's stats-source mapping (JOU-10, JOU-12): the
 * identity in force, null when the stored directory does not list it; the candidates while
 * the mapping is to establish, in the order of the search; or why neither shows.
 */
export type PlayerMapping =
  | Readonly<{ status: 'established'; identity: Candidate | null; teamNames: TeamNames }>
  | Readonly<{
      status: 'to_establish';
      candidates: readonly StoredCandidate[];
      teamNames: TeamNames;
    }>
  | Readonly<{ status: 'not_recorded' }>
  | Readonly<{ status: 'unavailable' }>;

// The one statistics source in use (CL-STA-23).
const STATS_SOURCE = 'sportsdataverse_espn';
const OF_SOURCE = eq(playerDirectoryEntries.statsSource, STATS_SOURCE);
const LATEST_SEASON = sql<string>`(SELECT max(${playerDirectoryEntries.season}) FROM ${playerDirectoryEntries} WHERE ${OF_SOURCE})`;

async function currentTeamNames(db: Database): Promise<TeamNames> {
  const current = await teams(db);
  return new Map(current.map((team) => [team.teamId, sentence('interface.teamName', team)]));
}

/**
 * The identity `sourcePlayerRef` as the stored directory describes it, or null when it does
 * not list it: the name of its latest season, its teams from the latest, each once, and its
 * first and last season. `followedAs` is null: the player it is linked to is the one shown.
 */
async function identityOf(db: Database, sourcePlayerRef: string): Promise<Candidate | null> {
  const lines = await db
    .select({
      displayName: playerDirectoryEntries.displayName,
      season: playerDirectoryEntries.season,
      teamId: playerDirectoryTeams.teamId,
      latestSeason: LATEST_SEASON,
    })
    .from(playerDirectoryEntries)
    .leftJoin(playerDirectoryTeams, eq(playerDirectoryTeams.entryId, playerDirectoryEntries.id))
    .where(and(OF_SOURCE, eq(playerDirectoryEntries.sourcePlayerRef, sourcePlayerRef)))
    .orderBy(desc(playerDirectoryEntries.season), desc(playerDirectoryTeams.lastGameOn));
  const latest = lines.at(0);
  const earliest = lines.at(-1);
  if (latest === undefined || earliest === undefined) {
    return null;
  }
  return {
    sourcePlayerRef,
    displayName: latest.displayName,
    currentTeamId: latest.season === latest.latestSeason ? latest.teamId : null,
    teamIds: [...new Set(lines.flatMap(({ teamId }) => teamId ?? []))],
    firstSeason: earliest.season,
    lastSeason: latest.season,
    followedAs: null,
  };
}

/** The stats-source mapping of the player `playerId`, and of no other, read from the database alone (JOU-10, JOU-12). */
export async function playerMapping(playerId: string): Promise<PlayerMapping> {
  const database = await getDb();
  if (!database.ok) {
    return { status: 'unavailable' };
  }
  const { db } = database;
  const [pending, established, teamNames] = await Promise.all([
    pendingMappings(db),
    establishedMappings(db),
    currentTeamNames(db),
  ]);
  const toEstablish = pending.find((mapping) => mapping.playerId === playerId);
  if (toEstablish !== undefined) {
    return { status: 'to_establish', candidates: toEstablish.candidates, teamNames };
  }
  const sourcePlayerRef = established.get(playerId);
  return sourcePlayerRef === undefined
    ? { status: 'not_recorded' }
    : { status: 'established', identity: await identityOf(db, sourcePlayerRef), teamNames };
}
