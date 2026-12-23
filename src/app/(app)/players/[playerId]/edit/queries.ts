import 'server-only';

import { getDb } from '@/lib/db';
import { teams } from '@/lib/games';
import { paths } from '@/lib/navigation';
import { get } from '@/lib/players';
import { sentence } from '@/lib/wording';

import { NONE } from './schema';

import type { IdentityToEdit } from './schema';

/**
 * The identity that the edit screen opens with (JOU-12, CL-JOU-16, CL-JOU-20): his name, his
 * variants in their stored order, his birthday, his current team and the version of his row
 * (CL-IHM-18), with the teams he may be given, "Without team" first, then the current teams
 * by location then name; null for a player who is not followed, or an identifier that names
 * none (CL-IHM-19), in a fixed number of statements. A server without a database is a deployment fault, which
 * the error screen shows.
 */
export async function identityToEdit(playerId: string): Promise<IdentityToEdit | null> {
  const database = await getDb();
  if (!database.ok) {
    throw new Error(`The server cannot read the player: ${database.error.kind}.`);
  }
  const [player, teamNames] = await Promise.all([get(database.db, playerId), teams(database.db)]);
  if (player === null) {
    return null;
  }
  return {
    playerId: player.id,
    displayName: player.displayName,
    variants: player.variants.map(({ kind, text, isAmbiguous }) => ({ kind, text, isAmbiguous })),
    shown: { version: player.rowVersion, birthday: player.birthday, teamId: player.currentTeamId },
    playerPage: paths.player(player.id),
    teams: [
      { value: NONE, label: sentence('players.withoutTeam') },
      ...teamNames.map((team) => ({
        value: String(team.teamId),
        label: sentence('interface.teamName', { location: team.location, name: team.name }),
      })),
    ],
  };
}
