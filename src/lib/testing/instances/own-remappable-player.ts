import { and, eq } from 'drizzle-orm';

import { playerDirectoryEntries, playerDirectoryTeams, teamSeasons } from '@/lib/db';
import { markMappingToEstablish } from '@/lib/games';

import { insertUnmappedPlayer } from '../factories/players';
import { firstRow } from '../rows';
import { ownDirectoryIdentity } from './own-directory-identity';

import type { InstanceKey, InstanceScenario } from '../instance-scenario';
import type { Database } from '@/lib/db';

/** An identity of the stored directory, as the instance answers it: its reference, its one season and its team. */
type RemappableIdentity = Readonly<{
  sourcePlayerRef: string;
  season: string;
  team: Readonly<{ id: number; name: string }>;
}>;

/** What `ownRemappablePlayer` wrote under one key: the player to map, and the two identities of that name. */
export type OwnRemappablePlayer = Readonly<{
  player: Readonly<{ id: string; name: string; status: 'paused' }>;
  identities: readonly [RemappableIdentity, RemappableIdentity];
}>;

// The team of the second identity, whose name no season changes.
const SECOND_TEAM = { location: 'Harbor City', name: 'Herons' } as const;

/** The source's reference of the second identity of the instance `key`. */
const referenceOf = (key: InstanceKey): string => `own-remappable-player-${key}`;

/**
 * The key of the first identity, which `ownDirectoryIdentity` writes: one of its own, so that
 * a test may seed that scenario too, under the same key.
 */
const firstIdentityKey = (key: InstanceKey): InstanceKey => `remappable${key}`;

/** Whether the second identity of the instance `key` is in `db`. */
async function isWritten(db: Database, key: InstanceKey): Promise<boolean> {
  const entries = await db
    .select({ id: playerDirectoryEntries.id })
    .from(playerDirectoryEntries)
    .where(eq(playerDirectoryEntries.sourcePlayerRef, referenceOf(key)));
  return entries.length > 0;
}

/** The team of the second identity: the Harbor City Herons. */
async function secondTeam(db: Database): Promise<RemappableIdentity['team']> {
  const { location, name } = SECOND_TEAM;
  const ofSecondTeam = and(eq(teamSeasons.location, location), eq(teamSeasons.name, name));
  const { id } = firstRow(
    await db.select({ id: teamSeasons.teamId }).from(teamSeasons).where(ofSecondTeam).limit(1),
    `the team ${location} ${name}`,
  );
  return { id, name: `${location} ${name}` };
}

/** Writes the second identity of the instance `key`: the entry `firstRef` again, under a reference and a team of its own. */
async function writeSecondIdentity(
  db: Database,
  key: InstanceKey,
  firstRef: string,
): Promise<RemappableIdentity> {
  const team = await secondTeam(db);
  const { entry, games } = firstRow(
    await db
      .select({
        entry: {
          statsSource: playerDirectoryEntries.statsSource,
          season: playerDirectoryEntries.season,
          displayName: playerDirectoryEntries.displayName,
          searchNames: playerDirectoryEntries.searchNames,
          fetchedAt: playerDirectoryEntries.fetchedAt,
        },
        games: {
          firstGameOn: playerDirectoryTeams.firstGameOn,
          lastGameOn: playerDirectoryTeams.lastGameOn,
        },
      })
      .from(playerDirectoryEntries)
      .innerJoin(playerDirectoryTeams, eq(playerDirectoryTeams.entryId, playerDirectoryEntries.id))
      .where(eq(playerDirectoryEntries.sourcePlayerRef, firstRef)),
    'the directory entry of the first identity',
  );
  const sourcePlayerRef = referenceOf(key);
  const written = firstRow(
    await db
      .insert(playerDirectoryEntries)
      .values({ ...entry, sourcePlayerRef })
      .returning({ id: playerDirectoryEntries.id }),
    'the directory entry written',
  );
  await db.insert(playerDirectoryTeams).values({ entryId: written.id, teamId: team.id, ...games });
  return { sourcePlayerRef, season: entry.season, team };
}

/**
 * Writes the instance `key`: what `ownDirectoryIdentity` writes, a second identity of the
 * same name and season with another team, and the paused player of that name, whose mapping
 * is to establish, with the two identities as candidates. Answers the player and the two
 * identities, in the order of the search.
 */
async function write(db: Database, key: InstanceKey): Promise<OwnRemappablePlayer> {
  const { identity, team } = await ownDirectoryIdentity.write(db, firstIdentityKey(key));
  const { sourcePlayerRef, name, season } = identity;
  const second = await writeSecondIdentity(db, key, sourcePlayerRef);
  const player = await insertUnmappedPlayer(db, { displayName: name, status: 'paused' });
  const marked = await db.transaction(async (tx) =>
    markMappingToEstablish(tx, { playerId: player.id }),
  );
  if (!marked.ok) {
    throw new Error(`The candidates were refused: ${marked.error.kind}`);
  }
  return {
    player: { id: player.id, name, status: 'paused' },
    identities: [{ sourcePlayerRef, season, team }, second],
  };
}

/**
 * The per-caller scenario of a player to map (TRV-76, JOU-10, JOU-12): two namesakes of the
 * stored directory, told apart by their teams, are the candidates of a player who is mapped
 * to neither, so that a journey confirms one, then the other. The player is paused and takes
 * no place under `players.maxActive`; the mapping stays to establish, so that a statistics
 * pass that another journey starts changes nothing of the player. Both identities have one
 * season, before the first covered one: a confirmation leaves nothing to fetch.
 */
export const ownRemappablePlayer: InstanceScenario<OwnRemappablePlayer> = {
  exists: isWritten,
  write,
};
