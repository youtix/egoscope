import { inArray } from 'drizzle-orm';

import { eventTypes } from '@/lib/db';

import { insertImport, insertRequest } from '../factories/backtests';
import { insertHistoricalEvent } from '../factories/events';
import { insertUnmappedPlayer } from '../factories/players';
import { insertEventType } from '../factories/taxonomy';

import type { InstanceKey, InstanceScenario } from '../instance-scenario';
import type { Database } from '@/lib/db';

/** A type of the instance: its identifier, a slug, and its name. */
type OwnType = Readonly<{ id: string; name: string }>;

/** A historical event of the instance's player: its identifier, its type and its description. */
type OwnEvent = Readonly<{ id: number; typeId: string; description: string }>;

/** What `ownTypesToMerge` wrote under one key: the three types, the player and his events. */
export type OwnTypesToMerge = Readonly<{
  types: readonly OwnType[];
  player: Readonly<{ id: string; name: string; status: 'paused' }>;
  events: readonly OwnEvent[];
}>;

// The three types, each named with the key after these words, and the dates of the player's
// historical events of each: two of the first type, one of the second, none of the third.
const TYPES = [
  { words: 'Locker room rift', eventDates: ['2024-01-12', '2024-12-03'] },
  { words: 'Public feud', eventDates: ['2025-03-18'] },
  { words: 'Contract standoff', eventDates: [] },
] as const;

// The period that the player's request asks of each type with events, within his career.
const REQUEST_START_ON = '2023-10-24';
const REQUEST_END_ON = '2026-11-08';

/** The slug that the type named `name` takes, as the taxonomy gives one: lowercase words joined by hyphens. */
const slugOf = (name: string): string => name.toLowerCase().replaceAll(' ', '-');

/** The three types of the instance `key`, each named with the key, with the dates of their events. */
const typesOf = (key: InstanceKey): readonly (OwnType & { eventDates: readonly string[] })[] =>
  TYPES.map(({ words, eventDates }) => {
    const name = `${words} ${key}`;
    return { id: slugOf(name), name, eventDates };
  });

/** The name of the player of the instance `key`, an invented one. */
const playerName = (key: InstanceKey): string => `Halvard Quillon ${key}`;

/** Whether a type of the instance `key` is in `db`. */
async function isWritten(db: Database, key: InstanceKey): Promise<boolean> {
  const types = await db
    .select({ id: eventTypes.id })
    .from(eventTypes)
    .where(
      inArray(
        eventTypes.id,
        typesOf(key).map((type) => type.id),
      ),
    );
  return types.length > 0;
}

/**
 * Writes the instance `key`: three validated research types named with the key, each with
 * the first version of its sheet; the paused player `Halvard Quillon <key>`, whose request
 * asks the first two types and whose import covers none of them, so that the instance adds
 * no coverage; and three historical events of his, two of the first type and one of the
 * second, which that import brought. Answers what it wrote.
 */
async function write(db: Database, key: InstanceKey): Promise<OwnTypesToMerge> {
  const types = typesOf(key);
  for (const { id, name } of types) {
    await insertEventType(db, { id, name });
  }
  const player = await insertUnmappedPlayer(db, { displayName: playerName(key), status: 'paused' });
  const withEvents = types.filter((type) => type.eventDates.length > 0);
  const request = await insertRequest(db, {
    playerId: player.id,
    types: withEvents.map((type) => ({
      eventTypeId: type.id,
      startOn: REQUEST_START_ON,
      endOn: REQUEST_END_ON,
    })),
  });
  const imported = await insertImport(db, { request, covered: [] });
  const events: OwnEvent[] = [];
  for (const { id: typeId, eventDates } of withEvents) {
    for (const on of eventDates) {
      const event = await insertHistoricalEvent(db, {
        playerId: player.id,
        originImportId: imported.id,
        overrides: {
          eventTypeId: typeId,
          sheetEventTypeId: typeId,
          referenceDateOn: on,
          description: `The player was at odds with his team on ${on}, instance ${key}.`,
        },
      });
      events.push({ id: event.id, typeId, description: event.description });
    }
  }
  return {
    types: types.map(({ id, name }) => ({ id, name })),
    player: { id: player.id, name: player.displayName, status: 'paused' },
    events,
  };
}

/**
 * The validated types that a merge journey chooses among (TAX-27, CL-TAX-20): three research
 * types of its own, named with its key, none derived from the calendar, and a few historical
 * events of the first two for a paused player of its own, so that a merged sheet that does
 * not cover the union leaves events to review. It writes no coverage period: a merge of its
 * types carries no coverage over.
 */
export const ownTypesToMerge: InstanceScenario<OwnTypesToMerge> = {
  exists: isWritten,
  write,
};
