// An event to add of a preview as the row to create (IMP-14, IMP-17, IMP-19, IMP-30,
// CL-IMP-02, CL-IMP-09, CL-IMP-21): its dates as written, its context, its sheet version,
// its sources and its warnings. Pure, and internal to the module, out of its barrel;
// `save-events.ts` writes what it gives.
import { canonicalValue } from '@/lib/ai-exchange';
import { toEpochMs, toIsoDate } from '@/lib/time';

import type { EventToAdd } from './preview-events';
import type { CheckedSource, ExchangeDate, ImportWarning } from '@/lib/ai-exchange';
import type { DateOrInstant, NewHistoricalEvent, NewImportWarning, NewSource } from '@/lib/events';

/** The event that a shared link names: one recorded before, or one of the same save, by its index there. */
export type SharedWith = Extract<NewImportWarning, Readonly<{ kind: 'shared_link' }>>['sharedWith'];

type PlainNewWarning = Exclude<NewImportWarning, Readonly<{ kind: 'shared_link' }>>;

/** What the row of an event takes from outside its preview. */
export type EventRowContext = Readonly<{
  playerId: string;
  /** Its type as the result writes it, which may be one that a merge absorbed since. */
  typeAsRead: string | undefined;
  /** The types that the request asked. */
  requestedIds: readonly string[];
  /** The sources it is recorded with, those of its duplicates included (CL-IMP-16). */
  sources: readonly CheckedSource[];
  /** The event that each shared link names, by the position it warns of; a position left out names none. */
  sharedWith: ReadonlyMap<number, SharedWith>;
}>;

/** A date of the result as stored: as written, with its instant and offset when it is timed (CL-IMP-09). */
function storedDate(date: ExchangeDate): DateOrInstant {
  const on = toIsoDate(date.on);
  return date.kind === 'date'
    ? { on, at: null }
    : { on, at: toEpochMs(date.at), offsetMinutes: date.offsetMinutes };
}

/** A source of the result as the row to create: its link as given with the cleaned one, and its texts, or none (IMP-14, CL-IMP-09). */
export function newSourceOf(source: CheckedSource): NewSource {
  const { url, cleanedUrl, outlet, title, publicationDate } = source;
  return {
    url,
    cleanedUrl,
    outlet: outlet ?? null,
    title: title ?? null,
    publicationDate: storedDate(publicationDate),
  };
}

/**
 * The sheet that an event is qualified under (IMP-30, CL-IMP-21): the version that its
 * checks gave, of its own type, or, for an event to requalify after a merge, of the type of
 * the request that judged it, the absorbed type when the request asked it and the surviving
 * one otherwise.
 */
function sheetOf(
  { event: { type }, eventTypeId }: EventToAdd,
  { typeAsRead, requestedIds }: EventRowContext,
): Pick<NewHistoricalEvent, 'sheetEventTypeId' | 'sheetVersionNumber'> {
  if (type.kind === 'split_choice') {
    throw new Error('An event that awaits its split choice has no sheet to be recorded under.');
  }
  const judgedAs = type.toRequalify ? canonicalValue(typeAsRead, requestedIds) : undefined;
  return { sheetEventTypeId: judgedAs ?? eventTypeId, sheetVersionNumber: type.sheetVersion };
}

type TextWarning = Extract<ImportWarning, Readonly<{ field: string }>>;
type SharedLink = Extract<ImportWarning, Readonly<{ kind: 'shared_link' }>>;

/** The position of the source that a warning names, none when it is about the event itself (CL-IMP-02). */
function sourceOf(warning: ImportWarning): Pick<PlainNewWarning, 'relatedPosition'> {
  return 'sourcePosition' in warning ? { relatedPosition: warning.sourcePosition } : {};
}

/** A warning on the type, a date, a source or a default as stored: its kind, with the cause and the source it names (CL-IMP-02). */
function plainWarningOf(
  warning: Exclude<ImportWarning, TextWarning | SharedLink>,
): PlainNewWarning {
  switch (warning.kind) {
    case 'source_dropped': {
      const { kind, cause, position } = warning;
      return { kind, sourceDropCause: cause, relatedPosition: position };
    }
    case 'source_outlet_or_title_missing': {
      return { kind: warning.kind, relatedPosition: warning.position };
    }
    case 'non_standard_date':
    case 'time_ignored':
    case 'attached_to_surviving_type':
    case 'type_not_declared_covered':
    case 'outside_declared_period':
    case 'confidence_defaulted':
    case 'context_defaulted': {
      return { kind: warning.kind, ...sourceOf(warning) };
    }
  }
}

/**
 * A warning of the preview as stored (IMP-17, IMP-19, CL-IMP-02): its kind with the text,
 * the cause, the position of the source or the other event that the kind names, never a
 * length, a maximum or a character; none for a shared link that names no event.
 */
function newWarningsOf(
  warning: ImportWarning,
  sharedWith: EventRowContext['sharedWith'],
): readonly NewImportWarning[] {
  if (warning.kind === 'shared_link') {
    const other = sharedWith.get(warning.otherPosition);
    return other === undefined ? [] : [{ kind: 'shared_link', sharedWith: other }];
  }
  return 'field' in warning
    ? [{ kind: warning.kind, field: warning.field, ...sourceOf(warning) }]
    : [plainWarningOf(warning)];
}

/**
 * An event to add of the preview as the historical event to create (IMP-14, IMP-19,
 * IMP-30, CL-IMP-02, CL-IMP-09, CL-IMP-21): under the type it is recorded under and the
 * sheet it is qualified under, with its date as written, its context indications as the
 * research gives them, without the detail of the context, which is stored nowhere, the
 * sources given and its warnings. Its precedence is `to_verify`, whatever the preview
 * shows: the recalculation that follows the save classifies it (IMP-18).
 */
export function newEventOf(toAdd: EventToAdd, context: EventRowContext): NewHistoricalEvent {
  const { event, eventTypeId, warnings } = toAdd;
  const { injuryReturn, gameStakes } = event.context;
  return {
    playerId: context.playerId,
    eventTypeId,
    ...sheetOf(toAdd, context),
    referenceDate: storedDate(event.publicDate),
    description: event.description,
    context: {
      injuryReturn: { value: injuryReturn, origin: 'research' },
      gameStakes: { value: gameStakes, origin: 'research' },
    },
    researchConfidence: event.researchConfidence,
    unverifiedNote: event.unverifiedNote ?? null,
    precedence: 'to_verify',
    sources: context.sources.map((source) => newSourceOf(source)),
    warnings: warnings.flatMap((warning) => newWarningsOf(warning, context.sharedWith)),
  };
}
