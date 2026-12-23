// What a row of the events to review shows of its event, written on the server for the
// client component of the row: the list writes it from the read of the events to review,
// and the action from the event as it now stands, for the notice of an event changed
// elsewhere (CL-IHM-18). Dates and numbers are written here, so that the row's client code
// carries no formatter of its own.
import 'server-only';

import { paths } from '@/lib/navigation';
import { sheetVersionLabel } from '@/lib/screen-parts';
import { formatDate, formatInstant, toEpochMs, toIsoDate } from '@/lib/time';

import type { EventRow } from '@/lib/events';
import type { EventToReview, StatusGroup, TypeLinkMark } from '@/lib/taxonomy';
import type { EpochMs, IsoDate } from '@/lib/time';
import type { Route } from 'next';

/**
 * An event as its row shows it, in written values: its version, which the next choice
 * sends (CL-IHM-18), its type, whose list shows it while it is marked, and its mark, null
 * once it is settled, when the row offers no choice.
 */
export type CurrentEvent = Readonly<{
  version: number;
  mark: TypeLinkMark | null;
  typeId: string;
  typeName: string;
  /** The address of the events to review of its type, written here as `href` is. */
  listHref: Route<`/types/${string}/review-events`>;
  referenceDate: string;
  sheetVersion: string;
  description: string;
}>;

/** An event of the list as its row shows it: what the notice shows, its mark, its player and its page. */
export type ShownEvent = CurrentEvent &
  Readonly<{
    mark: TypeLinkMark;
    eventId: number;
    playerName: string;
    /** The address of the event's page, written here: the row's client code imports no route module. */
    href: Route<`/events/${string}`>;
  }>;

/** The names of the types, by identifier: an event's own, and that of another type's sheet (CL-TAX-08). */
export type TypeNames = ReadonlyMap<string, string>;

/** The names of every type of `groups`, the groups of `listByStatus`, by identifier (CL-TAX-08). */
export function namesOf(groups: readonly StatusGroup[]): TypeNames {
  return new Map(groups.flatMap((group) => group.types.map((type) => [type.id, type.name])));
}

/** What a row shows of an event, before it is written. */
type EventValues = Readonly<{
  rowVersion: number;
  mark: TypeLinkMark | null;
  referenceDateOn: IsoDate | null;
  referenceAt: EpochMs | null;
  description: string;
  typeId: string;
  sheet: Readonly<{ typeId: string; versionNumber: number }>;
}>;

/**
 * The reference date of an event in the short form of a list (CL-IHM-04): its instant in
 * `zone` when it has one, else its date. An event has one or the other, which the checks of
 * `events` ensure.
 */
function referenceDateOf(event: EventValues, zone: string): string {
  if (event.referenceAt !== null) {
    return formatInstant(event.referenceAt, zone, 'short');
  }
  if (event.referenceDateOn === null) {
    throw new Error('An event to review has neither a reference date nor an instant.');
  }
  return formatDate(event.referenceDateOn);
}

/** The name of the type `typeId`, which `names` holds as it holds every type. */
function nameOf(typeId: string, names: TypeNames): string {
  const name = names.get(typeId);
  if (name === undefined) {
    throw new Error(`The type ${typeId} of an event is not among the types.`);
  }
  return name;
}

/** The name of the type whose sheet qualifies an event of another type (CL-TAX-08), else null. */
function otherSheetName(event: EventValues, names: TypeNames): string | null {
  return event.sheet.typeId === event.typeId ? null : nameOf(event.sheet.typeId, names);
}

/** What a row shows of `event`: its version, type and mark, and its facts written in `zone`. */
function currentOf(event: EventValues, zone: string, names: TypeNames): CurrentEvent {
  return {
    version: event.rowVersion,
    mark: event.mark,
    typeId: event.typeId,
    typeName: nameOf(event.typeId, names),
    listHref: paths.eventsToReview(event.typeId),
    referenceDate: referenceDateOf(event, zone),
    sheetVersion: sheetVersionLabel(event.sheet.versionNumber, otherSheetName(event, names)),
    description: event.description,
  };
}

/**
 * An event to review as its row shows it (TAX-23, TAX-25, TAX-29, CL-IHM-04, CL-TAX-08): its
 * player, its reference date in the short form in `zone`, its sheet version, naming the type
 * of the sheet when it is another's, and its description.
 */
export function shownEvent(event: EventToReview, zone: string, names: TypeNames): ShownEvent {
  const values = { ...event, sheet: event.version };
  return {
    ...currentOf(values, zone, names),
    mark: event.mark,
    eventId: event.eventId,
    playerName: event.player.displayName,
    href: paths.event(event.eventId),
  };
}

/** The columns of an event that the notice of an event changed elsewhere shows. */
export type EventFacts = Pick<
  EventRow,
  | 'rowVersion'
  | 'typeLinkMark'
  | 'referenceDateOn'
  | 'referenceAt'
  | 'description'
  | 'eventTypeId'
  | 'sheetEventTypeId'
  | 'sheetVersionNumber'
>;

/**
 * The event `row` as it now stands, for the notice of a choice refused because it changed
 * elsewhere (CL-IHM-18): the same facts as its row, in `zone`, the type it now has, and its
 * mark, null once it is settled.
 */
export function currentEvent(row: EventFacts, zone: string, names: TypeNames): CurrentEvent {
  return currentOf(
    {
      rowVersion: row.rowVersion,
      mark: row.typeLinkMark,
      referenceDateOn: row.referenceDateOn === null ? null : toIsoDate(row.referenceDateOn),
      referenceAt: row.referenceAt === null ? null : toEpochMs(row.referenceAt.getTime()),
      description: row.description,
      typeId: row.eventTypeId,
      sheet: { typeId: row.sheetEventTypeId, versionNumber: row.sheetVersionNumber },
    },
    zone,
    names,
  );
}
