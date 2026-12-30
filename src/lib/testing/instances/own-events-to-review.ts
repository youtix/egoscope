import { eq } from 'drizzle-orm';

import { cases, eventTypes, followedPlayers, typeSheetVersions } from '@/lib/db';
import { now } from '@/lib/time';

import { insertImport, insertRequest } from '../factories/backtests';
import { insertHistoricalEvent } from '../factories/events';
import { insertUnmappedPlayer } from '../factories/players';
import { insertEventType } from '../factories/taxonomy';
import { firstRow } from '../rows';

import type { InstanceKey, InstanceScenario } from '../instance-scenario';
import type { Database } from '@/lib/db';

/** A type of the instance: its identifier and its name. */
type OwnType = Readonly<{ id: string; name: string }>;

/** An event of the instance: its identifier and its description. */
type OwnEvent = Readonly<{ id: number; description: string }>;

/** What `ownEventsToReview` wrote under one key: the identifiers a journey needs and the names it reads. */
export type OwnEventsToReview = Readonly<{
  player: Readonly<{ id: string; name: string; status: 'paused' }>;
  narrowed: OwnType & Readonly<{ events: readonly OwnEvent[] }>;
  split: OwnType & Readonly<{ events: readonly OwnEvent[]; into: readonly OwnType[] }>;
  target: OwnType;
}>;

// The version of the narrowed type's sheet in force, and the one its events were qualified under.
const NARROWED_VERSION = 2;
const FIRST_VERSION = 1;
// How many events of each kind the instance gives: three to requalify, two to distribute.
const TO_REQUALIFY = 3;
const TO_DISTRIBUTE = 2;
// The periods that his request asks and its import covers, the factories' default.
const START_ON = '2023-10-24';
const END_ON = '2026-11-08';
// The days of his events, one per event, in the period of his request.
const EVENT_DAYS = ['2024-01-12', '2024-02-09', '2024-03-15', '2024-11-20', '2025-01-17'];

/** The name of the player of the instance `key`, an invented one. */
const playerName = (key: InstanceKey): string => `Ilario Venkman ${key}`;

/** The types of the instance `key`: its identifiers and names carry the key. */
function typesOf(key: InstanceKey) {
  const type = (slug: string, name: string): OwnType => ({
    id: `own-${slug}-${key}`,
    name: `${name} ${key}`,
  });
  return {
    narrowed: type('narrowed', 'Narrowed storm'),
    split: type('split', 'Split storm'),
    into: [type('split-local', 'Local storm'), type('split-national', 'National storm')],
    target: type('target', 'Target storm'),
  };
}

/** Whether a followed player of the instance `key` is in `db`. */
async function isWritten(db: Database, key: InstanceKey): Promise<boolean> {
  const players = await db
    .select({ id: followedPlayers.id })
    .from(followedPlayers)
    .where(eq(followedPlayers.displayName, playerName(key)));
  return players.length > 0;
}

/**
 * Narrows the sheet of `typeId`: a second version, of a substantive change that narrows the
 * type, in force from now on (TAX-21, TAX-25), as `modify` leaves it, without the marks and
 * the recalculation that `modify` records, which the instance writes itself.
 */
async function narrow(db: Database, type: OwnType): Promise<void> {
  await db.insert(typeSheetVersions).values({
    eventTypeId: type.id,
    versionNumber: NARROWED_VERSION,
    kind: 'substantive_change',
    substantiveScope: 'narrows',
    content: { name: type.name, definition: 'Wide coverage of one player within one day.' },
  });
  await db
    .update(eventTypes)
    .set({ currentVersionNumber: NARROWED_VERSION })
    .where(eq(eventTypes.id, type.id));
}

/**
 * Writes the types of the instance: the narrowed type at version 2, the split type withdrawn
 * as split into its two validated types, and the target of a reassignment, none
 * calendar-derived (CL-TAX-20).
 */
async function writeTypes(db: Database, types: ReturnType<typeof typesOf>): Promise<void> {
  await insertEventType(db, types.narrowed);
  await narrow(db, types.narrowed);
  await insertEventType(db, {
    ...types.split,
    status: 'withdrawn',
    withdrawalReasonKind: 'split_into',
  });
  for (const into of types.into) {
    await insertEventType(db, { ...into, splitFromTypeId: types.split.id });
  }
  await insertEventType(db, types.target);
}

/**
 * Writes a case of `playerId` and `type`, not measurable for want of a game, as the
 * recalculation leaves one historical event of a player without games: each event of the
 * instance holds one from the start, so that the run that a choice asks links no event
 * anew and moves no version that the list shows (CL-IHM-18).
 */
async function writeCase(db: Database, playerId: string, type: OwnType): Promise<number> {
  const written = await db
    .insert(cases)
    .values({
      playerId,
      eventTypeId: type.id,
      origin: 'historical',
      status: 'not_measurable',
      statusReason: 'no_game_within_window',
      referenceInstantAt: new Date(now()),
      referenceInstantOrigin: 'date_only',
    })
    .returning({ id: cases.id });
  return firstRow(written, 'the case of an event of the instance').id;
}

/**
 * Writes the historical events of `playerId`, which `importId` recorded, each of its type
 * of `marked` under version 1, marked as `marked` says, one per day of `EVENT_DAYS`, each in
 * a case of its own and with its precedence to verify, as the recalculation leaves an event
 * of a player whose mapping is not established (IMP-18, CL-SEN-05), for the same reason.
 */
async function writeEvents(
  db: Database,
  {
    playerId,
    importId,
    marked,
  }: Readonly<{
    playerId: string;
    importId: number;
    marked: readonly (readonly [OwnType, 'to_requalify' | 'to_distribute'])[];
  }>,
): Promise<OwnEvent[]> {
  const written: OwnEvent[] = [];
  for (const [index, [type, mark]] of marked.entries()) {
    const event = await insertHistoricalEvent(db, {
      playerId,
      originImportId: importId,
      overrides: {
        eventTypeId: type.id,
        sheetEventTypeId: type.id,
        sheetVersionNumber: FIRST_VERSION,
        typeLinkMark: mark,
        precedence: 'to_verify',
        caseId: await writeCase(db, playerId, type),
        referenceDateOn: EVENT_DAYS[index],
        description: `Event ${String(index + 1)} of ${type.name}, to review.`,
      },
    });
    written.push({ id: event.id, description: event.description });
  }
  return written;
}

/**
 * Writes the instance `key`: the paused player `Ilario Venkman <key>`, his request imported
 * for the instance's types; a validated research type at version 2, narrowed, with three of
 * his historical events qualified under version 1 and marked to requalify (TAX-25); a split
 * type, withdrawn as split into its two validated types, with two of his events marked to
 * distribute (TAX-29); and one more validated research type, a target of a reassignment.
 * No type is calendar-derived (CL-TAX-20). Answers what it wrote.
 */
async function write(db: Database, key: InstanceKey): Promise<OwnEventsToReview> {
  const types = typesOf(key);
  await writeTypes(db, types);
  const player = await insertUnmappedPlayer(db, { displayName: playerName(key), status: 'paused' });
  const covered = [types.narrowed, types.split].map(({ id }) => ({
    eventTypeId: id,
    startOn: START_ON,
    endOn: END_ON,
  }));
  const request = await insertRequest(db, { playerId: player.id, types: covered });
  const imported = await insertImport(db, { request, covered });
  const written = await writeEvents(db, {
    playerId: player.id,
    importId: imported.id,
    marked: [
      ...Array.from({ length: TO_REQUALIFY }, () => [types.narrowed, 'to_requalify'] as const),
      ...Array.from({ length: TO_DISTRIBUTE }, () => [types.split, 'to_distribute'] as const),
    ],
  });
  return {
    player: { id: player.id, name: player.displayName, status: 'paused' },
    narrowed: { ...types.narrowed, events: written.slice(0, TO_REQUALIFY) },
    split: { ...types.split, events: written.slice(TO_REQUALIFY), into: types.into },
    target: types.target,
  };
}

/**
 * The per-caller scenario of the screen of the events to review (TAX-25, TAX-29): events of
 * types of the instance's own, which a journey requalifies, distributes and erases without
 * touching any other journey's rows. Its types are validated, so it is seeded on the server
 * of the account journeys alone, where no journey reads every validated type. Its player is
 * paused, so that an instance takes no place under `players.maxActive`.
 */
export const ownEventsToReview: InstanceScenario<OwnEventsToReview> = {
  exists: isWritten,
  write,
};
