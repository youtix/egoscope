// What the correction form and its Server Action share (IMP-32, CL-IMP-31, CL-IHM-18): the
// names of the posted fields, the values the form starts with, and the state that the
// action answers. A plain module, so that the server action and the client form import
// the same names.
import type { EventRow } from '@/lib/events';
import type { ActionState } from '@/lib/result';
import type { SelectOption } from '@/lib/ui';

/** The names of the posted fields of the event itself. */
export const FIELDS = {
  eventType: 'eventType',
  publicDate: 'publicDate',
  publicTime: 'publicTime',
  publicZone: 'publicZone',
  description: 'description',
  injuryReturn: 'injuryReturn',
  gameStakes: 'gameStakes',
  researchConfidence: 'researchConfidence',
  unverifiedNote: 'unverifiedNote',
} as const;

/** The parts of a source that the form posts. */
export type SourcePart = 'url' | 'outlet' | 'title' | 'date' | 'time' | 'zone';

/** The posted name of the part `part` of the source row `key`: `sources.3.url`. */
export function sourceField(key: number, part: SourcePart): string {
  return `sources.${String(key)}.${part}`;
}

/** The link field of a source row, whose key it names: one per row, in the order of the form. */
export const SOURCE_LINK_FIELD = /^sources\.(?<key>\d{1,6})\.url$/u;

/** The values of each context indication, in the order of their glossary sets. */
export const INJURY_RETURNS = [
  'yes',
  'no',
  'unknown',
] as const satisfies readonly EventRow['injuryReturn'][];
export const GAME_STAKES = [
  'high',
  'normal',
  'unknown',
] as const satisfies readonly EventRow['gameStakes'][];
export const RESEARCH_CONFIDENCES = [
  'high',
  'medium',
  'low',
] as const satisfies readonly NonNullable<EventRow['researchConfidence']>[];

/** A date as the form shows it: its day `YYYY-MM-DD`, its time `HH:MM` or empty, its zone or empty for the owner's. */
export type DateFields = Readonly<{ on: string; time: string; zone: string }>;

/** A source as the form shows it. */
export type SourceFields = Readonly<{
  url: string;
  outlet: string;
  title: string;
  published: DateFields;
}>;

/** The two context indications of an event (DSN-07). */
export type ContextFields = Readonly<{
  injuryReturn: EventRow['injuryReturn'];
  gameStakes: EventRow['gameStakes'];
}>;

/**
 * The event as the form starts with it, by origin: a historical event with every field
 * that IMP-32 corrects, a calendar-derived one with its context alone (ADR 0015,
 * CL-IHM-21), a detected one with nothing, which the Lot 2 block corrects.
 */
export type EventEdit =
  | Readonly<{ origin: 'detected' }>
  | Readonly<{ origin: 'calendar'; version: number; context: ContextFields }>
  | Readonly<{
      origin: 'historical';
      version: number;
      /** The validated research types, and the event's own type when it is no longer one. */
      types: readonly SelectOption[];
      typeId: string;
      publicDate: DateFields;
      description: string;
      sources: readonly SourceFields[];
      context: ContextFields;
      researchConfidence: NonNullable<EventRow['researchConfidence']>;
      unverifiedNote: string;
      /** The owner's zone, named: "Paris time", which a time without a zone is read in. */
      zoneName: string;
    }>;

/** The current version of an event changed elsewhere, as label and value pairs (CL-IHM-18). */
export type CurrentFacts = readonly (readonly [string, string])[];

/** What the action answers to the form, with the version of the event that the next save carries. */
export type EditState = ActionState<CurrentFacts> & Readonly<{ version: number }>;

// An identifier of an `events` row: a whole number of at least 1, which its integer
// identity column holds up to 2^31 - 1; any other text names no event.
const EVENT_ID = /^[1-9]\d{0,9}$/u;
const MAX_EVENT_ID = 2_147_483_647;

/** The event that the route's segment names, if it can name one (CL-IHM-19). */
export function eventIdOf(segment: string): number | null {
  const id = EVENT_ID.test(segment) ? Number(segment) : null;
  return id !== null && id <= MAX_EVENT_ID ? id : null;
}
