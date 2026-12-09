// The problems that a correction of a historical event causes itself (IMP-32), as the
// coordinator decision of 2 December on IMP-32 reads it: a value that the correction
// changes is checked like a new value, so every problem of a changed type, public date
// or description, or of an added or changed source, is new; a problem that the stored
// event already has on a value that the correction leaves as it is, is not. The problems
// of both events come from the same checks of IMP-11 to IMP-14 (`checkEventParts`), each
// run with the true context of its own type. They sit apart from historical-checks.ts
// only to keep each file within the size limits.
import type { CorrectionProblem } from './historical-checks';
import type {
  DateReading,
  EventPartChecks,
  ResearchEvent,
  ResearchSource,
} from '@/lib/ai-exchange';
import type { DateOrInstant } from '@/lib/events';

/** A source as stored: its link, outlet and title, trimmed as the import keeps them, and its publication date. */
type StoredSource = Readonly<{
  url: string;
  outlet: string | null;
  title: string | null;
  publicationDate: DateOrInstant;
}>;

/** A stored source that a source of the corrected event leaves as it is, with its 1-based position among the stored ones. */
type Match<S extends StoredSource> = Readonly<{ position: number; source: S }>;

/** The value that a problem concerns: the type, the public date, the description, the sources as a whole, or one source by its 1-based position. */
type Subject = 'type' | 'publicDate' | 'description' | 'sources' | number;

/** A problem of an event, the value it concerns, and its code (IMP-19). */
type Found = Readonly<{ subject: Subject; code: string; problem: CorrectionProblem }>;

/** The problems of an event, in the import's order: its reasons to ignore it, its refusals, its dropped sources. */
type Problems = Readonly<{
  ignored: readonly Found[];
  refused: readonly Found[];
  dropped: readonly Found[];
}>;

/** The stored event, the corrected one as the checks read it, every problem of each (IMP-11 to IMP-14), and `backtests.maxSourcesPerEvent`. */
type CheckedPair = Readonly<{
  stored: Readonly<{
    eventTypeId: string;
    referenceDate: DateOrInstant;
    description: string;
    sources: readonly StoredSource[];
  }>;
  corrected: ResearchEvent;
  before: EventPartChecks;
  after: EventPartChecks;
  maxSourcesPerEvent: number;
}>;

/** Whether a date as read is the stored one: the same day, and the same instant or no time on both. */
function isSameDate(stored: DateOrInstant, reading: DateReading): boolean {
  if (!reading.ok || reading.date.on !== stored.on) {
    return false;
  }
  const { date } = reading;
  return stored.at === null
    ? date.kind === 'date'
    : date.kind === 'instant' && date.at === stored.at;
}

/** Whether a source of the corrected event leaves a stored one as it is: its link, outlet and title once trimmed, and its publication date. */
function isSameSource(stored: StoredSource, source: ResearchSource): boolean {
  return (
    stored.url === source.url?.trim() &&
    stored.outlet === (source.outlet?.trim() ?? null) &&
    stored.title === (source.title?.trim() ?? null) &&
    isSameDate(stored.publicationDate, source.publicationDate)
  );
}

/**
 * For each source of the corrected event, in its order, the stored source that it leaves
 * as it is, if any (IMP-32): the same link, outlet and title, trimmed as they are stored,
 * and the same publication date once read, the same day and the same instant or no time
 * on both. Sources are compared by what they are, never by their positions, which move.
 * Each stored source is left as it is by one source at most, the first in the corrected
 * order, as the write of the correction keeps each stored row once: a copy of it is added.
 */
export function unchangedSources<S extends StoredSource>(
  stored: readonly S[],
  corrected: ResearchEvent,
): readonly (Match<S> | undefined)[] {
  const unused = stored.map((source, index) => ({ position: index + 1, source }));
  return corrected.sources.map((source) => {
    const index = unused.findIndex((match) => isSameSource(match.source, source));
    return index === -1 ? undefined : unused.splice(index, 1)[0];
  });
}

/** A problem of an event, the value it concerns and its code. */
function found(subject: Subject, code: string, problem: CorrectionProblem): Found {
  return { subject, code, problem };
}

/** Every problem of an event, each with the value it concerns (IMP-11 to IMP-14). */
function problemsOf(parts: EventPartChecks): Problems {
  const scope = [
    { subject: 'type', check: parts.type },
    { subject: 'publicDate', check: parts.publicDate },
  ] satisfies readonly Readonly<{
    subject: Subject;
    check: EventPartChecks['type' | 'publicDate'];
  }>[];
  const description = parts.description.ok ? [] : parts.description.refusals;
  return {
    ignored: scope.flatMap(({ subject, check }) =>
      check.kind === 'ignored'
        ? [found(subject, check.reason, { kind: 'ignored', reason: check.reason })]
        : [],
    ),
    refused: [
      ...scope.flatMap(({ subject, check }) =>
        check.kind === 'refused'
          ? [found(subject, check.refusal.reason, { kind: 'refused', refusal: check.refusal })]
          : [],
      ),
      ...description.map((refusal) =>
        found('description', refusal.reason, { kind: 'refused', refusal }),
      ),
      ...parts.sourceRefusals.map((refusal) =>
        found('sourcePosition' in refusal ? refusal.sourcePosition : 'sources', refusal.reason, {
          kind: 'refused',
          refusal,
        }),
      ),
    ],
    dropped: parts.droppedSources.map((drop) => found(drop.position, drop.cause, drop)),
  };
}

/** The key under which a problem of the stored event is found: the value it concerns and its code. */
function keyOf(subject: Subject, code: string): string {
  return `${String(subject)}:${code}`;
}

/**
 * Whether a problem of the corrected event is new (IMP-32): it is the stored event's only
 * when it concerns a value that the correction leaves as it is, and the stored event has
 * it on that value. The sources as a whole stand for themselves while one source at least
 * stays: `no_valid_source` is then new only when the stored event does not have it, and a
 * correction that leaves no source is new whatever the stored event has, since one source
 * at least must stay (IMP-32).
 */
function newness(pair: CheckedPair): (problem: Found) => boolean {
  const { stored, corrected, before } = pair;
  const unchanged: Readonly<Record<Exclude<Subject, number>, boolean>> = {
    type: corrected.eventType === stored.eventTypeId,
    publicDate: isSameDate(stored.referenceDate, corrected.publicDate),
    description: corrected.description === stored.description,
    sources: corrected.sources.length > 0,
  };
  const matches = unchangedSources(stored.sources, corrected);
  const storedSubject = (subject: Subject): Subject | undefined => {
    if (typeof subject === 'number') {
      return matches[subject - 1]?.position;
    }
    return unchanged[subject] ? subject : undefined;
  };
  const { ignored, refused, dropped } = problemsOf(before);
  const storedKeys = new Set(
    [...ignored, ...refused, ...dropped].map(({ subject, code }) => keyOf(subject, code)),
  );
  return ({ subject, code }) => {
    const kept = storedSubject(subject);
    return kept === undefined || !storedKeys.has(keyOf(kept, code));
  };
}

/**
 * The problems that a correction of a historical event causes itself, under the import's
 * codes (IMP-11 to IMP-14, IMP-32, the coordinator decision of 2 December on IMP-32):
 * each problem of the corrected event that the stored event does not have on a value
 * that the correction leaves as it is, with the positions of the corrected event's
 * sources. A new reason to ignore it comes alone, the first one, as at an import; refusals
 * come first otherwise, then the sources dropped. More sources than an import keeps
 * (`backtests.maxSourcesPerEvent`) come last, unless the stored event has more already
 * and the correction adds none.
 */
export function correctionCauses(pair: CheckedPair): readonly CorrectionProblem[] {
  const isNew = newness(pair);
  const { ignored, refused, dropped } = problemsOf(pair.after);
  const count = pair.corrected.sources.length;
  const allowed = Math.max(pair.maxSourcesPerEvent, pair.stored.sources.length);
  const tooMany: readonly CorrectionProblem[] =
    count > allowed
      ? [{ kind: 'too_many_sources', maxSourcesPerEvent: pair.maxSourcesPerEvent }]
      : [];
  const firstIgnored = ignored.find((problem) => isNew(problem));
  const caused =
    firstIgnored === undefined
      ? [...refused, ...dropped].filter((problem) => isNew(problem))
      : [firstIgnored];
  return [...caused.map(({ problem }) => problem), ...tooMany];
}
