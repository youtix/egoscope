import { eq } from 'drizzle-orm';

import { followedPlayers } from '@/lib/db';

import { insertImport, insertRequest } from '../factories/backtests';
import { insertEventSource, insertHistoricalEvent } from '../factories/events';
import { insertUnmappedPlayer } from '../factories/players';
import { insertEventType } from '../factories/taxonomy';
import { present } from '../rows';

import type { InstanceKey, InstanceScenario } from '../instance-scenario';
import type { Database } from '@/lib/db';

/** What `ownProfiledPlayer` wrote under one key: the identifiers a journey needs and the names it reads. */
export type OwnProfiledPlayer = Readonly<{
  player: Readonly<{ id: string; name: string; status: 'paused' }>;
  request: Readonly<{ id: number; reference: string }>;
  imported: Readonly<{ id: number; sequenceNumber: number }>;
  eventType: Readonly<{ id: string; name: string }>;
  event: Readonly<{ id: number; description: string; referenceDateOn: string }>;
  source: Readonly<{ id: number; url: string; outlet: string; title: string }>;
}>;

/** The name of the player of the instance `key`, an invented one. */
const playerName = (key: InstanceKey): string => `Wystan Fairlow ${key}`;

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
 * `Wystan Fairlow <key>`, his request imported, which makes him profiled, one historical
 * event of his and its source, which the import added. Answers what it wrote.
 */
async function write(db: Database, key: InstanceKey): Promise<OwnProfiledPlayer> {
  const eventType = await insertEventType(db);
  const player = await insertUnmappedPlayer(db, { displayName: playerName(key), status: 'paused' });
  const request = await insertRequest(db, { playerId: player.id });
  const imported = await insertImport(db, { request });
  const event = await insertHistoricalEvent(db, {
    playerId: player.id,
    originImportId: imported.id,
    overrides: {
      description: `Every outlet covered the player on the same day, instance ${key}.`,
    },
  });
  const url = `https://news.example.com/own-profiled-player/${key}`;
  const source = await insertEventSource(db, {
    playerEventId: event.id,
    overrides: { url, cleanedUrl: url, addedByImportId: imported.id },
  });
  return {
    player: { id: player.id, name: player.displayName, status: 'paused' },
    request: { id: request.id, reference: request.reference },
    imported: { id: imported.id, sequenceNumber: imported.sequenceNumber },
    eventType: { id: eventType.id, name: eventType.name },
    event: {
      id: event.id,
      description: event.description,
      referenceDateOn: present(event.referenceDateOn, 'the date of the event'),
    },
    source: {
      id: source.id,
      url: source.url,
      outlet: present(source.outlet, 'the outlet of the source'),
      title: present(source.title, 'the title of the source'),
    },
  };
}

/**
 * The first per-caller scenario (TRV-76, JOU-04, JOU-15, JOU-17): a profiled player with
 * one historical event of a validated research type, which a journey may change or delete
 * without touching any other journey or device. His player is paused, so that an instance
 * takes no place under `players.maxActive`, while his profiles stay consultable and a
 * backtest may still be requested for him.
 */
export const ownProfiledPlayer: InstanceScenario<OwnProfiledPlayer> = {
  exists: isWritten,
  write,
};
