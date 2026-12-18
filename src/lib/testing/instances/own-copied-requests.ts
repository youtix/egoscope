import { eq } from 'drizzle-orm';

import { recordPromptCopied } from '@/lib/backtests';
import { followedPlayers } from '@/lib/db';

import { insertRequest } from '../factories/backtests';
import { insertUnmappedPlayer } from '../factories/players';
import { insertEventType } from '../factories/taxonomy';

import type { InstanceKey, InstanceScenario } from '../instance-scenario';
import type { Database } from '@/lib/db';

/** One player of the instance, and his request to do, whose prompt was copied. */
type CopiedRequest = Readonly<{
  player: Readonly<{ id: string; name: string }>;
  request: Readonly<{ id: number; reference: string }>;
}>;

/** What `ownCopiedRequests` wrote under one key: the two requests, in the order their prompts were copied. */
export type OwnCopiedRequests = Readonly<{ first: CopiedRequest; second: CopiedRequest }>;

/** The name of the first player of the instance `key`, an invented one. */
const firstPlayerName = (key: InstanceKey): string => `Corvin Haldane ${key}`;

/** The name of the second player of the instance `key`, an invented one. */
const secondPlayerName = (key: InstanceKey): string => `Maren Oakhurst ${key}`;

/** Whether a followed player of the instance `key` is in `db`. */
async function isWritten(db: Database, key: InstanceKey): Promise<boolean> {
  const players = await db
    .select({ id: followedPlayers.id })
    .from(followedPlayers)
    .where(eq(followedPlayers.displayName, firstPlayerName(key)));
  return players.length > 0;
}

/** A paused invented player named `displayName`, his request to do, and the copy of its prompt. */
async function writeCopiedRequest(db: Database, displayName: string): Promise<CopiedRequest> {
  const player = await insertUnmappedPlayer(db, { displayName, status: 'paused' });
  const request = await insertRequest(db, { playerId: player.id });
  await db.transaction(async (tx) => recordPromptCopied(tx, request.id, 'copied'));
  return {
    player: { id: player.id, name: player.displayName },
    request: { id: request.id, reference: request.reference },
  };
}

/**
 * Writes the instance `key`: the shared validated media storm, then two paused players,
 * `Corvin Haldane <key>` and `Maren Oakhurst <key>`, each with one request to do whose
 * prompt was copied, the second after the first, so that the second is the request in
 * progress and the first is the other one. Answers what it wrote.
 */
async function write(db: Database, key: InstanceKey): Promise<OwnCopiedRequests> {
  await insertEventType(db);
  const first = await writeCopiedRequest(db, firstPlayerName(key));
  const second = await writeCopiedRequest(db, secondPlayerName(key));
  return { first, second };
}

/**
 * The per-caller scenario of the "backtest in progress" banner (TRV-76, IHM-40, CL-IHM-13):
 * two requests to do, one per invented paused player, whose prompts were copied through
 * `recordPromptCopied`, the second after the first. Both copies read the clock once each,
 * so a clock that a journey fixed gives them the same instant, and the request written
 * second, the later identifier, is the one in progress. The players are paused, so that an
 * instance takes no place under `players.maxActive`.
 */
export const ownCopiedRequests: InstanceScenario<OwnCopiedRequests> = {
  exists: isWritten,
  write,
};
