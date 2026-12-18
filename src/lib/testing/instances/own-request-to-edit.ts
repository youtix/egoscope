import { eq } from 'drizzle-orm';

import { followedPlayers } from '@/lib/db';

import { insertRequest } from '../factories/backtests';
import { insertUnmappedPlayer } from '../factories/players';
import { insertEventType } from '../factories/taxonomy';

import type { InstanceKey, InstanceScenario } from '../instance-scenario';
import type { Database } from '@/lib/db';

/** What `ownRequestToEdit` wrote under one key: the player and the request a journey edits. */
export type OwnRequestToEdit = Readonly<{
  player: Readonly<{ id: string; name: string; status: 'paused' }>;
  request: Readonly<{ id: number; reference: string }>;
}>;

/** The name of the player of the instance `key`, an invented one. */
const playerName = (key: InstanceKey): string => `Corvin Ashdale ${key}`;

/** Whether a followed player of the instance `key` is in `db`. */
async function isWritten(db: Database, key: InstanceKey): Promise<boolean> {
  const players = await db
    .select({ id: followedPlayers.id })
    .from(followedPlayers)
    .where(eq(followedPlayers.displayName, playerName(key)));
  return players.length > 0;
}

/**
 * Writes the instance `key`: the shared validated media storm, the paused player
 * `Corvin Ashdale <key>`, whose first NBA game is unknown, and one request to do for him,
 * an initial manual one over the media storm from 24 October 2023 to 8 November 2026.
 * Answers what it wrote.
 */
async function write(db: Database, key: InstanceKey): Promise<OwnRequestToEdit> {
  await insertEventType(db);
  const player = await insertUnmappedPlayer(db, { displayName: playerName(key), status: 'paused' });
  const request = await insertRequest(db, { playerId: player.id });
  return {
    player: { id: player.id, name: player.displayName, status: 'paused' },
    request: { id: request.id, reference: request.reference },
  };
}

/**
 * A per-caller scenario (TRV-76, IHM-27, BKT-14, BKT-15): a request to do that a journey
 * updates, reduces to the end of a stored season and cancels without touching any other
 * journey or device. Its period ends after every season that the shared scenarios store,
 * so that a reduction offers them (CL-BKT-09). Its player is paused, so that an instance
 * takes no place under `players.maxActive`.
 */
export const ownRequestToEdit: InstanceScenario<OwnRequestToEdit> = {
  exists: isWritten,
  write,
};
