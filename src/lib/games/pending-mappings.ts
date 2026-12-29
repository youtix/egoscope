// The mappings to establish as the to-do list reads them, with their stored candidates
// (JOU-10, STA-03, IHM-20). Split from mapping.ts to keep each file within the size limit.
import { asc, eq, inArray } from 'drizzle-orm';

import { followedPlayers, mappingCandidates, statsSourceMappings } from '@/lib/db';
import { toEpochMs } from '@/lib/time';

import { linkedPlayers } from './directory';
import { TO_ESTABLISH } from './mapping';

import type { Candidate } from './directory';
import type { Database, Transaction } from '@/lib/db';
import type { PlayerId } from '@/lib/stats-engine';
import type { EpochMs } from '@/lib/time';

/** A candidate stored for a mapping to establish, preselected by a replacement source's crosswalk or not (CL-TRV-14). */
export type StoredCandidate = Candidate & Readonly<{ isPreselected: boolean }>;
/** A mapping to establish, for the to-do list, with its stored candidates (JOU-10, IHM-20). */
export type PendingMapping = Readonly<{
  mappingId: number;
  playerId: PlayerId;
  displayName: string;
  lastSearchedAt: EpochMs | null;
  candidates: readonly StoredCandidate[];
}>;

/**
 * The mappings to establish, by their player's name, each with its stored candidates in
 * the order the search gave them and the followed player each candidate is linked to
 * already: the to-do list's items (JOU-10, STA-03, IHM-20, CL-JOU-04).
 */
export async function pendingMappings(
  db: Database | Transaction,
): Promise<readonly PendingMapping[]> {
  const mappings = await db
    .select({
      mappingId: statsSourceMappings.id,
      playerId: statsSourceMappings.playerId,
      displayName: followedPlayers.displayName,
      searchedAt: statsSourceMappings.lastSearchedAt,
    })
    .from(statsSourceMappings)
    .innerJoin(followedPlayers, eq(followedPlayers.id, statsSourceMappings.playerId))
    .where(TO_ESTABLISH)
    .orderBy(asc(followedPlayers.displayName), asc(statsSourceMappings.id));
  if (mappings.length === 0) {
    return [];
  }
  const mappingIds = mappings.map((mapping) => mapping.mappingId);
  const rows = await db
    .select()
    .from(mappingCandidates)
    .where(inArray(mappingCandidates.mappingId, mappingIds))
    .orderBy(asc(mappingCandidates.id));
  const linked = await linkedPlayers(db, [...new Set(rows.map((row) => row.sourcePlayerRef))]);
  return mappings.map(({ searchedAt, ...mapping }) => ({
    ...mapping,
    lastSearchedAt: searchedAt === null ? null : toEpochMs(searchedAt.getTime()),
    candidates: rows
      .filter((row) => row.mappingId === mapping.mappingId)
      .map((row) => ({
        sourcePlayerRef: row.sourcePlayerRef,
        displayName: row.displayName,
        currentTeamId: row.currentTeamId,
        teamIds: row.teamIds,
        firstSeason: row.firstSeason,
        lastSeason: row.lastSeason,
        isPreselected: row.isPreselected,
        followedAs: linked.get(row.sourcePlayerRef) ?? null,
      })),
  }));
}
