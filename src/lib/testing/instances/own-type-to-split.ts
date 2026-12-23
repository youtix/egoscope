import { eq } from 'drizzle-orm';

import { eventTypes } from '@/lib/db';

import { insertImport, insertRequest } from '../factories/backtests';
import { insertHistoricalEvent } from '../factories/events';
import { insertUnmappedPlayer } from '../factories/players';
import { insertEventType } from '../factories/taxonomy';

import type { InstanceKey, InstanceScenario } from '../instance-scenario';
import type { Database } from '@/lib/db';

/** What `ownTypeToSplit` wrote under one key: the type a journey splits, and what it reads. */
export type OwnTypeToSplit = Readonly<{
  eventType: Readonly<{ id: string; name: string }>;
  player: Readonly<{ id: string; name: string; status: 'paused' }>;
  eventCount: number;
}>;

// The period of his request, which his import covers for the type.
const REQUEST_START_ON = '2023-10-24';
const REQUEST_END_ON = '2026-11-08';
// The reference dates of his events of the type, inside that period.
const EVENT_DATES = ['2024-11-20', '2025-02-11'] as const;

/** The identifier of the type of the instance `key`: a validated research type of its own. */
const typeId = (key: InstanceKey): string => `own-split-${key}`;

/** The name of the player of the instance `key`, an invented one. */
const playerName = (key: InstanceKey): string => `Linden Marrow ${key}`;

/** Whether the type of the instance `key` is in `db`. */
async function isWritten(db: Database, key: InstanceKey): Promise<boolean> {
  const types = await db
    .select({ id: eventTypes.id })
    .from(eventTypes)
    .where(eq(eventTypes.id, typeId(key)));
  return types.length > 0;
}

/**
 * Writes the instance `key`: the validated research type `own-split-<key>`, its sheet
 * complete, the paused player `Linden Marrow <key>`, his request of that type imported,
 * which covers it, and two historical events of his of that type. Answers what it wrote.
 */
async function write(db: Database, key: InstanceKey): Promise<OwnTypeToSplit> {
  const eventType = await insertEventType(db, {
    id: typeId(key),
    name: `Type to split ${key}`,
  });
  const player = await insertUnmappedPlayer(db, { displayName: playerName(key), status: 'paused' });
  const periods = [{ eventTypeId: eventType.id, startOn: REQUEST_START_ON, endOn: REQUEST_END_ON }];
  const request = await insertRequest(db, { playerId: player.id, types: periods });
  const imported = await insertImport(db, { request, covered: periods });
  for (const [index, referenceDateOn] of EVENT_DATES.entries()) {
    await insertHistoricalEvent(db, {
      playerId: player.id,
      originImportId: imported.id,
      overrides: {
        eventTypeId: eventType.id,
        sheetEventTypeId: eventType.id,
        referenceDateOn,
        description: `The player answered a columnist in public, time ${String(index + 1)}, instance ${key}.`,
      },
    });
  }
  return {
    eventType: { id: eventType.id, name: eventType.name },
    player: { id: player.id, name: player.displayName, status: 'paused' },
    eventCount: EVENT_DATES.length,
  };
}

/**
 * The per-caller scenario of the split journey (TAX-29): a validated research type of the
 * instance's own with two events, which a journey splits, withdrawing the type and marking
 * its events to distribute, without touching any other journey's type. Its player is
 * paused, so that an instance takes no place under `players.maxActive`.
 */
export const ownTypeToSplit: InstanceScenario<OwnTypeToSplit> = {
  exists: isWritten,
  write,
};
