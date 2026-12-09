// The checks of a historical correction (IMP-32, CL-IMP-31), read causally by the
// coordinator decision of 2 December on IMP-32: the import's checks of IMP-11 to IMP-14
// run against the player's NBA career on the stored event and on the event that the
// correction would leave, each with its own type, and the correction is refused only for
// the problems that it causes itself (correction-causes.ts): every problem of a value
// that it changes, none that the stored event already has on a value that it leaves as
// it is. They sit apart from historical-edit.ts only to keep each file within the size
// limits.
import 'server-only';

import { checkEventParts } from '@/lib/ai-exchange';
import { firstNbaGame } from '@/lib/games';
import { getParams } from '@/lib/params';
import { err, ok } from '@/lib/result';
import { cleanLink } from '@/lib/stats-engine';
import { resolveTypeId } from '@/lib/taxonomy';
import {
  canonicalTimeZone,
  localOccurrenceInstant,
  now,
  parseIsoDate,
  parseTimeOfDay,
  toEpochMs,
  toIsoDate,
  toZoned,
  userDay,
} from '@/lib/time';

import { correctionCauses, unchangedSources } from './correction-causes';

import type {
  CheckedSource,
  DateReading,
  EventCheckContext,
  EventPartChecks,
  ExchangeDate,
  ImportIgnoreReason,
  ImportRefusal,
  ResearchEvent,
  ResearchSource,
  SourceWarning,
  TaxonomyType,
} from '@/lib/ai-exchange';
import type { Transaction } from '@/lib/db';
import type {
  CorrectedSource,
  DateOrInstant,
  EventChanges,
  EventCorrection,
  HistoricalEvent,
  PublicDate,
} from '@/lib/events';
import type { ParamReader } from '@/lib/params';
import type { Result } from '@/lib/result';
import type { TypeResolution } from '@/lib/taxonomy';
import type { EpochMs } from '@/lib/time';

/**
 * A date as the owner types it (CL-IMP-31): a day written `YYYY-MM-DD`, an optional time
 * written `HH:MM`, and with a time its time zone, his own (`display.timeZone`) when none
 * is given.
 */
export type TypedDate = Readonly<{ on: string; time: string | null; timeZone: string | null }>;

/** A source as the owner types it: its link, outlet and title as written, and its publication date. */
export type TypedSource = Readonly<{
  url: string;
  outlet: string | null;
  title: string | null;
  publication: TypedDate;
}>;

/**
 * A correction as the edit screen sends it, with the `row_version` it showed (CL-IHM-18):
 * each field given replaces the stored value, a field left out keeps it. `sources` lists
 * every source the event keeps: one left out is removed.
 */
export type HistoricalCorrection = Pick<
  EventChanges,
  | 'playerId'
  | 'eventTypeId'
  | 'description'
  | 'injuryReturn'
  | 'gameStakes'
  | 'researchConfidence'
  | 'unverifiedNote'
> &
  Readonly<{
    expectedVersion: number;
    publicDate?: TypedDate;
    sources?: readonly TypedSource[];
  }>;

/**
 * A check of IMP-11 to IMP-14 that the corrected event fails because of the correction,
 * under the code that the import gives it (IMP-32): a refusal, a reason to ignore the
 * event, a source that the import would not keep, or more sources than an import keeps
 * (`backtests.maxSourcesPerEvent`).
 */
export type CorrectionProblem =
  | Readonly<{ kind: 'refused'; refusal: ImportRefusal }>
  | Readonly<{ kind: 'ignored'; reason: ImportIgnoreReason }>
  | Extract<SourceWarning, Readonly<{ kind: 'source_dropped' }>>
  | Readonly<{ kind: 'too_many_sources'; maxSourcesPerEvent: number }>;

/** The checks that a correction fails, each with the import's code. */
export type FailedChecks = Readonly<{
  kind: 'failed_checks';
  problems: readonly CorrectionProblem[];
}>;

/** What the checks of the stored event and of the corrected one share: all but their types (CL-IMP-31). */
type SharedContext = Omit<EventCheckContext, 'taxonomy' | 'requestedTypes'> &
  Readonly<{ sheetVersion: number }>;

/** An event as the checks read it, its type always given. */
type CheckedEvent = ResearchEvent & Readonly<{ eventType: string }>;

const UTC = 'UTC';
const MS_PER_MINUTE = 60_000;
// The career has no lower bound while the first NBA game is unknown (CL-IMP-31): every
// calendar date written YYYY-MM-DD sorts after this one.
const NO_LOWER_BOUND = '0000-01-01';
// Any status but validated makes the checks ignore an event alike (IMP-11): the one that
// stands for a type the owner cannot choose, not validated, absorbed by a merge or split.
const NOT_CHOOSABLE = 'proposed';

/** A date as read, with its text. */
function reading(text: string, date: ExchangeDate): DateReading {
  return { ok: true, text, date, warning: undefined };
}

/** The offset from UTC, in minutes, of `zone` at `at`. */
function offsetAt(at: EpochMs, zone: string): number {
  const local = toZoned(at, zone);
  return (localOccurrenceInstant(local.on, local.time, UTC) - at) / MS_PER_MINUTE;
}

/**
 * A date typed by the owner as the checks read it (CL-IMP-31): its time, 00:00 included,
 * read in its zone, his own by default; a day, a time or a zone that cannot be read makes
 * it malformed or nonexistent, as at an import.
 */
function typedReading(typed: TypedDate, ownerZone: string): DateReading {
  const day = parseIsoDate(typed.on);
  if (!day.ok) {
    return { ok: false, error: { kind: day.error.kind, text: typed.on } };
  }
  if (typed.time === null) {
    return reading(typed.on, { kind: 'date', on: day.on });
  }
  const time = parseTimeOfDay(typed.time);
  if (!time.ok) {
    return { ok: false, error: { kind: time.error.kind, text: typed.time } };
  }
  const zoneName = typed.timeZone ?? ownerZone;
  const zone = canonicalTimeZone(zoneName);
  if (!zone.ok) {
    return { ok: false, error: { kind: 'malformed', text: zoneName } };
  }
  const at = localOccurrenceInstant(day.on, typed.time, zone.zone);
  const offsetMinutes = offsetAt(at, zone.zone);
  return reading(`${typed.on}T${typed.time}`, { kind: 'instant', on: day.on, at, offsetMinutes });
}

/** A stored date as the checks read it. */
function storedReading(date: DateOrInstant): DateReading {
  return date.at === null
    ? reading(date.on, { kind: 'date', on: date.on })
    : reading(date.on, { kind: 'instant', ...date });
}

/** A source as the checks read it: its texts as written, and its publication date as read. */
function researchSource(
  source: Readonly<{ url: string; outlet: string | null; title: string | null }>,
  publicationDate: DateReading,
): ResearchSource {
  const { url, outlet, title } = source;
  return { url, outlet: outlet ?? undefined, title: title ?? undefined, publicationDate };
}

/**
 * The event as the correction would leave it, as the checks read it, the stored event
 * itself for a correction that gives nothing: its context, its research confidence and
 * its unverified note left out, since they refuse nothing (IMP-15) and `applyCorrection`
 * checks the note (DSN-20, DSN-21).
 */
function correctedEvent(
  event: HistoricalEvent,
  correction: HistoricalCorrection,
  ownerZone: string,
): CheckedEvent {
  const { publicDate, sources } = correction;
  const description = (correction.description ?? event.description).trim();
  return {
    eventType: correction.eventTypeId ?? event.eventTypeId,
    publicDate:
      publicDate === undefined
        ? storedReading(event.referenceDate)
        : typedReading(publicDate, ownerZone),
    description: description === '' ? undefined : description,
    sources:
      sources === undefined
        ? event.sources.map((source) =>
            researchSource(source, storedReading(source.publicationDate)),
          )
        : sources.map((source) =>
            researchSource(source, typedReading(source.publication, ownerZone)),
          ),
    context: { injuryReturn: undefined, gameStakes: undefined, detail: undefined },
    researchConfidence: undefined,
    unverifiedNote: undefined,
  };
}

/** The type as the checks know it (IMP-11): only a validated type is one the owner can choose. */
function taxonomyOf(resolution: TypeResolution): readonly TaxonomyType[] {
  switch (resolution.kind) {
    case 'unknown': {
      return [];
    }
    case 'validated': {
      return [{ id: resolution.typeId, standing: 'research', status: 'validated' }];
    }
    case 'calendar_derived': {
      return [{ id: resolution.typeId, standing: 'calendar_derived' }];
    }
    case 'not_validated':
    case 'merged':
    case 'split': {
      return [{ id: resolution.typeId, standing: 'research', status: NOT_CHOOSABLE }];
    }
  }
}

/**
 * What the checks of a correction depend on besides the type (IMP-32, CL-IMP-31): the
 * player's NBA career up to the owner's day of the correction, from his first NBA game or
 * with no lower bound while it is unknown; the parameters of the import, and the instant
 * of the correction (CL-IMP-10). The covered types and the sheet version only give
 * warnings and a version that a correction does not keep, `applyCorrection` stamping the
 * version in force (CL-TAX-22): none is declared covered, and the version is the event's
 * own.
 */
async function sharedContext(
  tx: Transaction,
  event: HistoricalEvent,
  params: ParamReader,
): Promise<SharedContext> {
  const at = now();
  const career = { startOn: NO_LOWER_BOUND, endOn: userDay(at, params.get('display.timeZone')) };
  const first = await firstNbaGame(tx, event.playerId);
  return {
    sheetVersion: event.sheetVersionNumber,
    coveredTypes: [],
    declaredPeriod: career,
    firstNbaGameOn: first?.firstNbaGameOn,
    splitChoices: [],
    maxDescriptionLength: params.get('events.maxDescriptionLength'),
    maxSourcesPerEvent: params.get('backtests.maxSourcesPerEvent'),
    maxSourceLeadDays: params.get('imports.maxSourceLeadDays'),
    sourceRules: {
      cleanLink,
      disallowedDomains: params.get('imports.disallowedSourceDomains'),
      checkedAt: at,
    },
  };
}

/**
 * Every problem that the checks of IMP-11 to IMP-14 find on `event` (IMP-32): its type as
 * the only one requested, over the career, and the context shared by both events.
 */
async function partChecks(
  tx: Transaction,
  event: CheckedEvent,
  shared: SharedContext,
): Promise<EventPartChecks> {
  const taxonomy = taxonomyOf(await resolveTypeId(tx, event.eventType));
  const { sheetVersion, ...rest } = shared;
  const period = shared.declaredPeriod;
  const requestedTypes = taxonomy.map(({ id }) => ({ id, period, sheetVersion }));
  return checkEventParts(event, 1, { ...rest, taxonomy, requestedTypes });
}

/** A date that the checks accepted, as `events` stores it (CL-IMP-09). */
function publicDateOf(date: ExchangeDate): PublicDate {
  const on = toIsoDate(date.on);
  return date.kind === 'date'
    ? { on, at: null }
    : { on, at: toEpochMs(date.at), offsetMinutes: date.offsetMinutes };
}

/** A source that the checks kept, with its cleaned link (CL-IMP-14, CL-IMP-25). */
function correctedSource(source: CheckedSource): CorrectedSource {
  const { url, cleanedUrl, outlet, title } = source;
  const publication = publicDateOf(source.publicationDate);
  return { url, cleanedUrl, outlet: outlet ?? null, title: title ?? null, publication };
}

/** A source that the correction leaves as it is, as stored (CL-IMP-25). */
function storedSource(source: HistoricalEvent['sources'][number]): CorrectedSource {
  const { url, cleanedUrl, outlet, title, publicationDate } = source;
  return { url, cleanedUrl, outlet, title, publication: publicationDate };
}

/** -1, 0 or 1 as the first value comes before, with or after the second. */
function compare(left: number | string, right: number | string): number {
  return Number(left > right) - Number(left < right);
}

/**
 * Sources from the oldest, as an import keeps them (CL-IMP-16): by calendar date, then,
 * on one date, a source with a time before one without, and sources with a time by their
 * instants; the sort keeps full ties in their order.
 */
function byAge(left: CorrectedSource, right: CorrectedSource): number {
  const byDate = compare(left.publication.on, right.publication.on);
  return byDate === 0
    ? compare(left.publication.at ?? Infinity, right.publication.at ?? Infinity)
    : byDate;
}

/**
 * Every source of a correction that passes, oldest first (CL-IMP-16): one that the
 * correction leaves as it is, as stored, even when a check drops it now, since that drop
 * is the stored event's; an added or changed one as the checks keep it, with its cleaned
 * link (CL-IMP-14, CL-IMP-25).
 */
function correctionSources(
  event: HistoricalEvent,
  corrected: ResearchEvent,
  after: EventPartChecks,
): readonly CorrectedSource[] {
  const listed = unchangedSources(event.sources, corrected).flatMap((match, index) =>
    match === undefined
      ? after.keptSources
          .filter(({ position }) => position === index + 1)
          .map((kept) => correctedSource(kept))
      : [storedSource(match.source)],
  );
  return listed.toSorted(byAge);
}

/** Whether a text given is the stored one once trimmed, none and an empty text alike (CL-IMP-26). */
function isSameText(given: string | null, stored: string | null): boolean {
  return (given?.trim() ?? '') === (stored ?? '');
}

/** The description and the unverified note of a correction, each unless it is the stored one once trimmed. */
function changedTexts(
  event: HistoricalEvent,
  texts: Readonly<{
    description: HistoricalCorrection['description'];
    unverifiedNote: HistoricalCorrection['unverifiedNote'];
  }>,
): Pick<EventCorrection, 'description' | 'unverifiedNote'> {
  const { description, unverifiedNote } = texts;
  return {
    ...(description !== undefined &&
      !isSameText(description, event.description) && { description }),
    ...(unverifiedNote !== undefined &&
      !isSameText(unverifiedNote, event.unverifiedNote) && { unverifiedNote }),
  };
}

/**
 * The correction that `events.applyCorrection` takes once it passes the checks: its typed
 * public date as read, its sources as `correctionSources` gives them, and none of the
 * fields given with their stored values, a type equal to the stored one and a description
 * or an unverified note equal to it once trimmed, so that the checks of an event's
 * creation (DSN-20, DSN-21) refuse no value that the owner left as it was.
 */
function passingCorrection(
  event: HistoricalEvent,
  correction: HistoricalCorrection,
  checked: Readonly<{ corrected: ResearchEvent; after: EventPartChecks }>,
): EventCorrection {
  const { publicDate, sources, eventTypeId, description, unverifiedNote, ...plain } = correction;
  const { corrected, after } = checked;
  const typed = publicDate === undefined ? undefined : corrected.publicDate;
  return {
    ...plain,
    ...(eventTypeId !== undefined && eventTypeId !== event.eventTypeId && { eventTypeId }),
    ...changedTexts(event, { description, unverifiedNote }),
    ...(typed?.ok === true && { publicDate: publicDateOf(typed.date) }),
    ...(sources !== undefined && { sources: correctionSources(event, corrected, after) }),
  };
}

/**
 * The correction of the historical event `event` that `events.applyCorrection` takes, or
 * the checks that it fails, with the import's codes (IMP-11 to IMP-14, IMP-32, CL-IMP-31).
 * Read causally, by the coordinator decision of 2 December on IMP-32: the checks run
 * against the player's NBA career up to the owner's day on the stored event and on the
 * event that the correction would leave, each with its own type, and the correction is
 * refused for each problem that it causes itself. A value that it changes is checked like
 * a new one, so every problem of a changed type (which must be validated), public date or
 * description, or of an added or changed source, refuses it; a problem that the stored
 * event already has on a value that it leaves as it is refuses nothing, such as a type
 * withdrawn since the import or a stored source on a domain disallowed since. Its typed
 * dates are read in their zones, and its sources come trimmed, with their cleaned links,
 * oldest first (CL-IMP-14, CL-IMP-16).
 */
export async function checkedCorrection(
  tx: Transaction,
  event: HistoricalEvent,
  correction: HistoricalCorrection,
): Promise<Result<EventCorrection, FailedChecks>> {
  const params = await getParams(tx);
  const ownerZone = params.get('display.timeZone');
  const shared = await sharedContext(tx, event, params);
  const stored = correctedEvent(event, { expectedVersion: correction.expectedVersion }, ownerZone);
  const corrected = correctedEvent(event, correction, ownerZone);
  const after = await partChecks(tx, corrected, shared);
  const problems = correctionCauses({
    stored: event,
    corrected,
    before: await partChecks(tx, stored, shared),
    after,
    maxSourcesPerEvent: shared.maxSourcesPerEvent,
  });
  return problems.length > 0
    ? err({ kind: 'failed_checks', problems })
    : ok(passingCorrection(event, correction, { corrected, after }));
}
