import { eq } from 'drizzle-orm';

import { followedPlayers } from '@/lib/db';

import { insertRequest } from '../factories/backtests';
import { insertUnmappedPlayer } from '../factories/players';
import { BEREAVEMENT, validatedBereavementType } from '../worlds/sensitive-crosscutting-lot1';

import type { InstanceKey, InstanceScenario } from '../instance-scenario';
import type { Database } from '@/lib/db';

/** What `ownBereavementRequestToDo` wrote under one key: the identifiers a journey needs and the names it reads. */
export type OwnBereavementRequestToDo = Readonly<{
  player: Readonly<{ id: string; name: string; status: 'paused' }>;
  request: Readonly<{ id: number; reference: string; startOn: string; endOn: string }>;
  eventType: Readonly<{ id: string; name: string }>;
}>;

// The period that the request asks: from the first season of the league's schedule to the
// end of the default request's period.
const REQUESTED_PERIOD = { startOn: '2023-10-24', endOn: '2026-11-08' } as const;

/** The name of the player of the instance `key`, an invented one. */
const playerName = (key: InstanceKey): string => `Alder Pennick ${key}`;

/** Whether a followed player of the instance `key` is in `db`. */
async function isWritten(db: Database, key: InstanceKey): Promise<boolean> {
  const players = await db
    .select({ id: followedPlayers.id })
    .from(followedPlayers)
    .where(eq(followedPlayers.displayName, playerName(key)));
  return players.length > 0;
}

/**
 * Writes the instance `key`: the shared validated bereavement type, the paused player
 * `Alder Pennick <key>`, and his request to do over that type. Answers what it wrote.
 */
async function write(db: Database, key: InstanceKey): Promise<OwnBereavementRequestToDo> {
  const eventType = await validatedBereavementType(db);
  const player = await insertUnmappedPlayer(db, { displayName: playerName(key), status: 'paused' });
  const request = await insertRequest(db, {
    playerId: player.id,
    types: [{ eventTypeId: BEREAVEMENT, ...REQUESTED_PERIOD }],
  });
  return {
    player: { id: player.id, name: player.displayName, status: 'paused' },
    request: { id: request.id, reference: request.reference, ...REQUESTED_PERIOD },
    eventType: { id: eventType.id, name: eventType.name },
  };
}

/**
 * A per-caller scenario (TRV-76, DSN-26): a paused player with an initial request to do
 * over the validated bereavement type, which a journey that pastes a fixture result may
 * import, and so withdraw its event, without touching any other journey or device. His
 * player is paused, so that an instance takes no place under `players.maxActive`. His
 * mapping is still to establish and he follows no team yet: the withdrawal reads neither,
 * and a team (CL-JOU-20) would need a league season, whose loading sets a parameter that
 * the parameters journey reads, which `own-player-to-delete` alone does for its journey.
 */
export const ownBereavementRequestToDo: InstanceScenario<OwnBereavementRequestToDo> = {
  exists: isWritten,
  write,
};
