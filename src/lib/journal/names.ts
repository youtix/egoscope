import { eq, inArray } from 'drizzle-orm';

import { backtestRequests, cases, events, eventTypes, followedPlayers, imports } from '@/lib/db';
import { formatDate, toEpochMs, toIsoDate, userDay } from '@/lib/time';
import { formatCount, sentence } from '@/lib/wording';

import type { JournalObjectRef, ObjectKind } from './references';
import type { Database, Transaction } from '@/lib/db';
import type { IsoDate } from '@/lib/time';

type Reader = Database | Transaction;

/**
 * The name of a live object, and for an import the request it belongs to, by which its
 * screen is found (IHM-38).
 */
export type ReferenceName = Readonly<{ name: string; requestId?: number }>;

/** The names of the live objects that entries name, each under `nameKey` of its reference. */
export type ReferenceNames = ReadonlyMap<string, ReferenceName>;

/** No name at all: every subject then reads by what it is ("a followed player"). */
export const NO_NAMES: ReferenceNames = new Map();

/** The key of a reference in `ReferenceNames`: its kind and its identifier. */
export const nameKey = (ref: JournalObjectRef): string => `${ref.kind}:${String(ref.id)}`;

/** One name read: the identifier of its object, then its name. */
type Named = readonly [id: string | number, name: ReferenceName];

/**
 * The lookup of the names of one kind of object: one statement for all its identifiers,
 * a date read as the owner's day in `timeZone`.
 */
type Lookup = (
  db: Reader,
  ids: readonly (string | number)[],
  timeZone: string,
) => Promise<readonly Named[]>;

const textIds = (ids: readonly (string | number)[]): string[] =>
  ids.filter((id) => typeof id === 'string');

const numberIds = (ids: readonly (string | number)[]): number[] =>
  ids.filter((id) => typeof id === 'number');

/** What names an event: its type, its player and its reference date or instant. */
type EventNaming = Readonly<{
  type: string;
  player: string;
  day: string | null;
  at: Date | null;
  precision: string | null;
}>;

/**
 * The reference date of an event: its day, for a historical or calendar-derived event, or
 * the owner's day of its reference instant, for a detected one; none when it has no date.
 */
function referenceDay(event: EventNaming, timeZone: string): IsoDate | null {
  if (event.day !== null) {
    return toIsoDate(event.day);
  }
  return event.precision === 'none' || event.at === null
    ? null
    : userDay(toEpochMs(event.at.getTime()), timeZone);
}

/** An event by its type, its player and its reference date, which TRV-41 names it by. */
function eventName(event: EventNaming, timeZone: string): string {
  const { type, player } = event;
  const day = referenceDay(event, timeZone);
  return day === null
    ? sentence('crossCutting.undatedEventNamed', { type, player })
    : sentence('crossCutting.eventNamed', { type, player, date: formatDate(day) });
}

// How each kind of object is named while it exists (CL-TRV-10, operations.md section 1.2):
// a player by his name, a type by its name, an event by its type, player and date and a case
// by its player and type (both read through the event or the case, which the entry alone
// names), a request by its reference, an import by its number and its request. The other
// kinds keep the words of what they are.
const LOOKUPS = new Map<ObjectKind, Lookup>([
  [
    'player',
    async (db, ids) => {
      const rows = await db
        .select({ id: followedPlayers.id, name: followedPlayers.displayName })
        .from(followedPlayers)
        .where(inArray(followedPlayers.id, textIds(ids)));
      return rows.map(({ id, name }) => [id, { name }]);
    },
  ],
  [
    'eventType',
    async (db, ids) => {
      const rows = await db
        .select({ id: eventTypes.id, name: eventTypes.name })
        .from(eventTypes)
        .where(inArray(eventTypes.id, textIds(ids)));
      return rows.map(({ id, name }) => [
        id,
        { name: sentence('crossCutting.typeNamed', { type: name }) },
      ]);
    },
  ],
  [
    'event',
    async (db, ids, timeZone) => {
      const rows = await db
        .select({
          id: events.id,
          player: followedPlayers.displayName,
          type: eventTypes.name,
          day: events.referenceDateOn,
          at: events.referenceAt,
          precision: events.referenceDatePrecision,
        })
        .from(events)
        .innerJoin(followedPlayers, eq(followedPlayers.id, events.playerId))
        .innerJoin(eventTypes, eq(eventTypes.id, events.eventTypeId))
        .where(inArray(events.id, numberIds(ids)));
      return rows.map(({ id, ...event }) => [id, { name: eventName(event, timeZone) }]);
    },
  ],
  [
    'case',
    async (db, ids) => {
      const rows = await db
        .select({ id: cases.id, player: followedPlayers.displayName, type: eventTypes.name })
        .from(cases)
        .innerJoin(followedPlayers, eq(followedPlayers.id, cases.playerId))
        .innerJoin(eventTypes, eq(eventTypes.id, cases.eventTypeId))
        .where(inArray(cases.id, numberIds(ids)));
      return rows.map(({ id, player, type }) => [
        id,
        { name: sentence('crossCutting.caseNamed', { player, type }) },
      ]);
    },
  ],
  [
    'backtestRequest',
    async (db, ids) => {
      const rows = await db
        .select({ id: backtestRequests.id, reference: backtestRequests.reference })
        .from(backtestRequests)
        .where(inArray(backtestRequests.id, numberIds(ids)));
      return rows.map(({ id, reference }) => [
        id,
        { name: sentence('crossCutting.requestNamed', { reference }) },
      ]);
    },
  ],
  [
    'import',
    async (db, ids) => {
      const rows = await db
        .select({
          id: imports.id,
          number: imports.sequenceNumber,
          requestId: imports.backtestRequestId,
          reference: backtestRequests.reference,
        })
        .from(imports)
        .innerJoin(backtestRequests, eq(backtestRequests.id, imports.backtestRequestId))
        .where(inArray(imports.id, numberIds(ids)));
      return rows.map(({ id, number, requestId, reference }) => [
        id,
        {
          name: sentence('crossCutting.importNamed', { number: formatCount(number), reference }),
          requestId,
        },
      ]);
    },
  ],
]);

/**
 * The names of the live objects that `refs` name, read at display (CL-TRV-10, TRV-41),
 * a date as the owner's day in `timeZone`:
 * one statement per kind of object named, whatever the number of entries, and none for a
 * kind that keeps the words of what it is. An object that is gone has no name, so its
 * entry keeps those words.
 */
export async function referenceNames(
  db: Reader,
  refs: readonly (JournalObjectRef | null)[],
  timeZone: string,
): Promise<ReferenceNames> {
  const idsByKind = new Map<ObjectKind, Set<string | number>>();
  for (const ref of refs) {
    if (ref !== null) {
      idsByKind.set(ref.kind, (idsByKind.get(ref.kind) ?? new Set()).add(ref.id));
    }
  }
  const names = new Map<string, ReferenceName>();
  for (const [kind, lookup] of LOOKUPS) {
    const ids = idsByKind.get(kind);
    if (ids === undefined) {
      continue;
    }
    const found = await lookup(db, [...ids], timeZone);
    for (const [id, name] of found) {
      names.set(nameKey({ kind, id }), name);
    }
  }
  return names;
}
