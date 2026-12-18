// What the prefilter searches (DET-02, DET-04, CL-DET-29), read under the prefilter's
// lock. Split from prefilter.ts for its size; internal to the module.
import 'server-only';

import { sql } from 'drizzle-orm';

import { teams } from '@/lib/games';
import { getParams } from '@/lib/params';
import { list, variantsOfActivePlayers } from '@/lib/players';

import type { SearchedPlayer } from './name-matcher';
import type { Transaction } from '@/lib/db';

const FIRST_PAGE = 1;
// The transaction lock that each article's prefilter and each re-prefilter hold, so that a
// player or a variant that the owner adds meanwhile is searched by one or the other.
const PREFILTER_LOCK = 'detection.prefilter';

/**
 * The players that a prefilter searches, the owner's zone that dates its exposure counts,
 * and the age past which a re-prefilter leaves an article alone (DET-07).
 */
export type Search = Readonly<{
  players: readonly SearchedPlayer[];
  zone: string;
  maxAgeDays: number;
}>;

/** The current team of each active player, read page by page from the follow list (CL-DET-29). */
async function currentTeamIds(tx: Transaction): Promise<ReadonlyMap<string, number | null>> {
  const teamOf = new Map<string, number | null>();
  let page = FIRST_PAGE;
  let hasNextPage = true;
  while (hasNextPage) {
    const listed = await list(tx, { page });
    for (const player of listed.players) {
      teamOf.set(player.id, player.currentTeamId);
    }
    ({ hasNextPage } = listed);
    page += 1;
  }
  return teamOf;
}

/**
 * The active players as the prefilter searches them, and no paused or withdrawn one
 * (DET-02, JOU-18, H-DET-01): his display name, his variants with their ambiguous marks
 * (JOU-09), and the name of the team his record holds now, among the current teams
 * (CL-DET-29). With the parameters that the prefilter reads.
 */
async function searchOf(tx: Transaction): Promise<Search> {
  const params = await getParams(tx);
  const names = await variantsOfActivePlayers(tx);
  const teamOf = await currentTeamIds(tx);
  const currentTeams = await teams(tx);
  // Keyed by what the follow list gives, so that a player without a team finds none.
  const teamNames = new Map<number | null | undefined, string>(
    currentTeams.map((team) => [team.teamId, team.name]),
  );
  const players = names.map(({ playerId, displayName, variants }) => ({
    playerId,
    names: [{ text: displayName, isAmbiguous: false }, ...variants],
    teamName: teamNames.get(teamOf.get(playerId)) ?? null,
  }));
  return {
    players,
    zone: params.get('display.timeZone'),
    maxAgeDays: params.get('collection.maxArticleAgeDays'),
  };
}

/**
 * Takes, in the transaction `tx`, the lock that every prefilter of an article and every
 * re-prefilter holds until `tx` ends, then reads what the prefilter searches (DET-02,
 * DET-07): read only after the lock, the names are those of every addition, reactivation
 * or variant committed before it, and one committed after it re-prefilters the articles
 * that `tx` prefilters, since it waits for `tx` to end.
 */
export async function searchUnderLock(tx: Transaction): Promise<Search> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${PREFILTER_LOCK}))`);
  return searchOf(tx);
}
