import { eq } from 'drizzle-orm';

import { eventTypes } from '@/lib/db';

import { insertImport, insertRequest } from '../factories/backtests';
import { insertHistoricalEvent } from '../factories/events';
import { insertUnmappedPlayer } from '../factories/players';
import { insertEventType } from '../factories/taxonomy';

import type { InstanceKey, InstanceScenario } from '../instance-scenario';
import type { Database } from '@/lib/db';

/** What `ownTypeToModify` wrote under one key: the type that a journey modifies, and its event. */
export type OwnTypeToModify = Readonly<{
  eventType: Readonly<{ id: string; name: string }>;
  player: Readonly<{ id: string; name: string; status: 'paused' }>;
  event: Readonly<{ id: number; description: string }>;
}>;

// The period that his request asks and its import covers, those of the factories' default.
const PERIOD_START_ON = '2023-10-24';
const PERIOD_END_ON = '2026-11-08';

/** The identifier of the validated type of the instance `key`. */
const typeId = (key: InstanceKey): string => `own-modify-${key}`;

/** Whether the type of the instance `key` is in `db`. */
async function isWritten(db: Database, key: InstanceKey): Promise<boolean> {
  const types = await db
    .select({ id: eventTypes.id })
    .from(eventTypes)
    .where(eq(eventTypes.id, typeId(key)));
  return types.length > 0;
}

/**
 * Writes the instance `key`: the validated research type `own-modify-<key>`, named
 * `Practice walkout <key>`, at version 1, its sheet that of the factories' media storm;
 * the paused player `Ansel Varrow <key>`, whose backtest request over that type is
 * imported; and one historical event of his, of that type, qualified under version 1.
 * Answers what it wrote.
 */
async function write(db: Database, key: InstanceKey): Promise<OwnTypeToModify> {
  const type = await insertEventType(db, { id: typeId(key), name: `Practice walkout ${key}` });
  const player = await insertUnmappedPlayer(db, {
    displayName: `Ansel Varrow ${key}`,
    status: 'paused',
  });
  const periods = [{ eventTypeId: type.id, startOn: PERIOD_START_ON, endOn: PERIOD_END_ON }];
  const request = await insertRequest(db, { playerId: player.id, types: periods });
  const imported = await insertImport(db, { request, covered: periods });
  const event = await insertHistoricalEvent(db, {
    playerId: player.id,
    originImportId: imported.id,
    overrides: {
      eventTypeId: type.id,
      sheetEventTypeId: type.id,
      description: `The player left practice before its end, instance ${key}.`,
    },
  });
  return {
    eventType: { id: type.id, name: type.name },
    player: { id: player.id, name: player.displayName, status: 'paused' },
    event: { id: event.id, description: event.description },
  };
}

/**
 * A per-caller scenario (TRV-76, TAX-21, TAX-22, TAX-25): a validated research type of the
 * instance's own, with one event of its own player qualified under its version 1, that a
 * journey of the account server modifies, formally then substantively, without touching
 * any other journey: no shared scenario's profile, coverage or prompt reads the type. Only
 * the account journeys seed it, since a validated type of its own changes what every
 * profiled player of the installation lacks. Its player is paused, so that an instance
 * takes no place under `players.maxActive`.
 */
export const ownTypeToModify: InstanceScenario<OwnTypeToModify> = {
  exists: isWritten,
  write,
};
