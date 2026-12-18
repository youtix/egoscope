import 'server-only';

import { getDb } from '@/lib/db';
import { getEvent } from '@/lib/events';
import { getParam } from '@/lib/params';
import { getType, validatedSheets } from '@/lib/taxonomy';
import {
  canonicalTimeZone,
  formatDate,
  formatInstant,
  formatZoneName,
  toEpochMs,
  toZoned,
} from '@/lib/time';
import { definition, formatCount, sentence, valueLabel } from '@/lib/wording';

import type { ContextFields, CurrentFacts, DateFields, EventEdit } from './historical-edit-fields';
import type { Database, Transaction } from '@/lib/db';
import type { DateOrInstant, HistoricalEvent, PlayerEvent } from '@/lib/events';
import type { SelectOption } from '@/lib/ui';

/** The event to correct, as the form starts with it, and the owner's zone (CL-IHM-04). */
export type EditRead = Readonly<{ edit: EventEdit; zone: string }>;

const MS_PER_MINUTE = 60_000;
const MINUTES_PER_HOUR = 60;
const UTC = 'UTC';
// What separates the parts of one source in the current version of a changed event.
const SOURCE_PARTS_SEPARATOR = ' — ';

/** A row that a foreign key keeps, found missing: a bug. */
function kept<T>(row: T | null): T {
  if (row === null) {
    throw new Error('An event names a type that the database does not hold.');
  }
  return row;
}

/**
 * The zone of the database whose offset is `offsetMinutes` all year, `Etc/GMT+5` for
 * -05:00, whose sign the database inverts; none for an offset that no such zone has.
 */
function offsetZone(offsetMinutes: number): string | null {
  if (offsetMinutes % MINUTES_PER_HOUR !== 0) {
    return null;
  }
  const hours = -offsetMinutes / MINUTES_PER_HOUR;
  if (hours === 0) {
    return UTC;
  }
  const zone = `Etc/GMT${hours > 0 ? '+' : ''}${String(hours)}`;
  return canonicalTimeZone(zone).ok ? zone : null;
}

/**
 * A stored date as the form shows it (CL-IMP-31, CL-IMP-09): a date alone with no time;
 * an instant at the time it was written, in the owner's zone when that zone gave it its
 * offset, otherwise in the zone of its offset, so that saving it unchanged changes
 * nothing; an offset that no zone has all year, such as +05:30, shows in the owner's zone,
 * and a save that leaves the public date as shown leaves it out (`shownPublicDate`).
 */
function dateFields(date: DateOrInstant, zone: string): DateFields {
  if (date.at === null) {
    return { on: date.on, time: '', zone: '' };
  }
  const owner = toZoned(date.at, zone);
  const written = toZoned(toEpochMs(date.at + date.offsetMinutes * MS_PER_MINUTE), UTC);
  const writtenZone = offsetZone(date.offsetMinutes);
  return writtenZone === null || (owner.on === written.on && owner.time === written.time)
    ? { ...owner, zone: '' }
    : { ...written, zone: writtenZone };
}

/** The two context indications of an event (DSN-07). */
function contextOf(event: PlayerEvent): ContextFields {
  return {
    injuryReturn: event.context.injuryReturn.value,
    gameStakes: event.context.gameStakes.value,
  };
}

/**
 * The types the owner can choose (IMP-32, CL-IMP-29): the validated research types, and
 * first the event's own type when it is no longer one, so that a correction of another
 * field keeps it (CL-IMP-37).
 */
async function typeOptions(db: Database, typeId: string): Promise<readonly SelectOption[]> {
  const sheets = await validatedSheets(db, 'import');
  const validated = sheets.map(({ id, name }) => ({ value: id, label: name }));
  if (validated.some(({ value }) => value === typeId)) {
    return validated;
  }
  const own = kept(await getType(db, typeId));
  return [{ value: typeId, label: own.sheet.name }, ...validated];
}

/** Every field of a historical event that IMP-32 corrects, as stored. */
async function historicalEdit(
  db: Database,
  event: HistoricalEvent,
  zone: string,
): Promise<EventEdit> {
  return {
    origin: 'historical',
    version: event.rowVersion,
    types: await typeOptions(db, event.eventTypeId),
    typeId: event.eventTypeId,
    publicDate: dateFields(event.referenceDate, zone),
    description: event.description,
    sources: event.sources.map((source) => ({
      url: source.url,
      outlet: source.outlet ?? '',
      title: source.title ?? '',
      published: dateFields(source.publicationDate, zone),
    })),
    context: contextOf(event),
    researchConfidence: event.researchConfidence,
    unverifiedNote: event.unverifiedNote ?? '',
    zoneName: formatZoneName(zone),
  };
}

/** What the form of an event starts with, by its origin (ADR 0015, CL-IHM-21). */
async function editOf(db: Database, event: PlayerEvent, zone: string): Promise<EventEdit> {
  switch (event.origin) {
    case 'historical': {
      return historicalEdit(db, event, zone);
    }
    case 'calendar': {
      return { origin: 'calendar', version: event.rowVersion, context: contextOf(event) };
    }
    case 'detected': {
      return { origin: 'detected' };
    }
  }
}

/**
 * The event `eventId` as the correction screen starts with it, and the owner's zone, or
 * null when no event has that identifier (CL-IHM-19). A server without a database is a
 * deployment fault, which the error screen shows.
 */
export async function readEventEdit(eventId: number): Promise<EditRead | null> {
  const database = await getDb();
  if (!database.ok) {
    throw new Error(`The server cannot read the event: ${database.error.kind}.`);
  }
  const { db } = database;
  const event = await getEvent(db, eventId);
  if (event === null) {
    return null;
  }
  const zone = await getParam(db, 'display.timeZone');
  return { edit: await editOf(db, event, zone), zone };
}

/**
 * The public date of event `eventId` as its form shows it now, in the owner's zone, or
 * null for an event that has no such field (IMP-32, CL-IMP-31): a save that posts it as
 * shown leaves it out, since the form names no fixed offset such as +05:30 and would
 * otherwise type the same instant again at the owner's offset.
 */
export async function shownPublicDate(
  tx: Transaction,
  eventId: number,
): Promise<DateFields | null> {
  const event = await getEvent(tx, eventId);
  return event?.origin === 'historical'
    ? dateFields(event.referenceDate, await getParam(tx, 'display.timeZone'))
    : null;
}

/** A stored date, written in full, an instant in the owner's zone (IHM-13, CL-IHM-04). */
function writtenDate(date: DateOrInstant, zone: string): string {
  return date.at === null ? formatDate(date.on, 'full') : formatInstant(date.at, zone, 'full');
}

/** The context indications, written. */
function contextFacts(event: PlayerEvent): CurrentFacts {
  const { injuryReturn, gameStakes } = contextOf(event);
  return [
    [sentence('interface.returnFromInjury'), valueLabel('InjuryReturn', injuryReturn)],
    [sentence('interface.gameStakes'), valueLabel('GameStakes', gameStakes)],
  ];
}

/** Every corrected field of a historical event, written. */
async function historicalFacts(
  db: Database,
  event: HistoricalEvent,
  zone: string,
): Promise<CurrentFacts> {
  const type = kept(await getType(db, event.eventTypeId));
  return [
    [definition('eventType').label, type.sheet.name],
    [sentence('imports.correctionPublicDate'), writtenDate(event.referenceDate, zone)],
    [sentence('interface.description'), event.description],
    ...event.sources.map((source, index): readonly [string, string] => [
      sentence('imports.correctionSource', { n: formatCount(index + 1) }),
      [source.url, source.outlet, source.title, writtenDate(source.publicationDate, zone)]
        .filter((part) => part !== null)
        .join(SOURCE_PARTS_SEPARATOR),
    ]),
    ...contextFacts(event),
    [
      definition('researchConfidence').label,
      valueLabel('ResearchConfidence', event.researchConfidence),
    ],
    [
      sentence('imports.correctionUnverifiedNote'),
      event.unverifiedNote ?? sentence('taxonomy.valueNone'),
    ],
  ];
}

/**
 * The current version of event `eventId`, which a save refused as changed elsewhere
 * shows beside the owner's input (CL-IHM-18): the fields that its form corrects, written,
 * and the version that the next save carries; null once the event is gone (CL-IHM-19).
 */
export async function currentVersion(
  db: Database,
  eventId: number,
): Promise<Readonly<{ facts: CurrentFacts; version: number }> | null> {
  const event = await getEvent(db, eventId);
  if (event === null) {
    return null;
  }
  const facts =
    event.origin === 'historical'
      ? await historicalFacts(db, event, await getParam(db, 'display.timeZone'))
      : contextFacts(event);
  return { facts, version: event.rowVersion };
}
