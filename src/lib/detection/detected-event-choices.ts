// What the detected-events list is filtered by (IHM-32): the players and the types that at
// least one detected event has, by name. The list is paged by the database, so its choices
// are read on their own, never taken from a page of it.
import 'server-only';

import { asc, eq } from 'drizzle-orm';

import { events, eventTypes, followedPlayers } from '@/lib/db';

import type { Reader } from './queries';

/** A player or a type that the filter offers: its identifier and its name. */
export type DetectedEventChoice = Readonly<{ id: string; name: string }>;

/** The choices of the two filters of the detected events, each by name. */
export type DetectedEventChoices = Readonly<{
  players: readonly DetectedEventChoice[];
  types: readonly DetectedEventChoice[];
}>;

// The order of the names as a person reads them, which is not the database's order of letters.
const NAME_ORDER = new Intl.Collator('en-US');

/** `choices` by name; those of one name keep the order in which they were read. */
const byName = (choices: readonly DetectedEventChoice[]): readonly DetectedEventChoice[] =>
  choices.toSorted((left, right) => NAME_ORDER.compare(left.name, right.name));

/**
 * The players and the types that the detected events can be filtered by (IHM-32, IHM-18):
 * every player and every type that a detected event has, once, under its current name,
 * whatever the status of the event, the player or the type, so that the filter never hides
 * a choice. Each list is by name, two of one name by identifier. Two statements.
 */
export async function detectedEventChoices(db: Reader): Promise<DetectedEventChoices> {
  const detectedOnly = eq(events.origin, 'detected');
  const players = await db
    .selectDistinct({ id: followedPlayers.id, name: followedPlayers.displayName })
    .from(events)
    .innerJoin(followedPlayers, eq(followedPlayers.id, events.playerId))
    .where(detectedOnly)
    .orderBy(asc(followedPlayers.id));
  const types = await db
    .selectDistinct({ id: eventTypes.id, name: eventTypes.name })
    .from(events)
    .innerJoin(eventTypes, eq(eventTypes.id, events.eventTypeId))
    .where(detectedOnly)
    .orderBy(asc(eventTypes.id));
  return { players: byName(players), types: byName(types) };
}
