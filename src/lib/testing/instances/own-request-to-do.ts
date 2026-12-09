import { eq } from 'drizzle-orm';

import { followedPlayers } from '@/lib/db';

import { insertRequest } from '../factories/backtests';
import { insertUnmappedPlayer } from '../factories/players';
import { insertEventType } from '../factories/taxonomy';

import type { InstanceKey, InstanceScenario } from '../instance-scenario';
import type { Database } from '@/lib/db';

/** What `ownRequestToDo` wrote under one key: the request a journey copies and the text it reads back. */
export type OwnRequestToDo = Readonly<{
  player: Readonly<{ id: string; name: string; status: 'paused' }>;
  request: Readonly<{ id: number; reference: string; promptText: string }>;
}>;

/** The name of the player of the instance `key`, an invented one. */
const playerName = (key: InstanceKey): string => `Marisol Thackeray ${key}`;

// A prompt over several lines, with accents, curly and straight quotes and a dash, which a
// copy must put on the clipboard byte for byte.
const PROMPT_TEXT = [
  'DEEP RESEARCH — EVENT HISTORY OF AN NBA PLAYER',
  'Request issued by Egoscope, a personal app.',
  '',
  'Player: Marisol Thackeray — « événements publics » of “the player”, as he said: "it\'s fine".',
  'Period to cover: from his first NBA game to 2026-11-08 inclusive.',
].join('\n');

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
 * `Marisol Thackeray <key>` and one request to do for him, an initial manual one whose
 * prompt was never copied (`lastCopiedAt` unset), with a prompt of several lines. Answers
 * what it wrote.
 */
async function write(db: Database, key: InstanceKey): Promise<OwnRequestToDo> {
  await insertEventType(db);
  const player = await insertUnmappedPlayer(db, { displayName: playerName(key), status: 'paused' });
  const request = await insertRequest(db, {
    playerId: player.id,
    overrides: { promptText: PROMPT_TEXT },
  });
  return {
    player: { id: player.id, name: player.displayName, status: 'paused' },
    request: { id: request.id, reference: request.reference, promptText: request.promptText },
  };
}

/**
 * A per-caller scenario (TRV-76, BKT-20, IHM-39): a request to do whose prompt was never
 * copied, which a journey may copy, share and read back without touching any other
 * journey or device: a copy changes the request's `last_copied_at` and shows the "backtest
 * in progress" banner again, so the shared request that another journey reads is never
 * copied. Its player is paused, so that an instance takes no place under `players.maxActive`.
 */
export const ownRequestToDo: InstanceScenario<OwnRequestToDo> = {
  exists: isWritten,
  write,
};
