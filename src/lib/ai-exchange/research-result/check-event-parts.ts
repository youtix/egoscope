// The checks of IMP-11 to IMP-14 on one event of a research result, each part of the
// event judged on its own: its type and its public date (check-scope.ts), its
// description and its sources (check-sources.ts). No ignore reason stops them, so that
// the import (check-events.ts) and a correction of a historical event (IMP-32) read the
// same checks, the import stopping at the first reason and the correction comparing every
// problem of the stored event with those of the corrected one.
import { checkText } from '../text-rules';
import { checkScopeParts } from './check-scope';
import { checkSources, isTooEarly, oldestFirst } from './check-sources';
import { hasPossibleCitationMarker, hasPossibleStatistics } from './text-signals';

import type { EventCheckContext, ImportRefusal, ImportWarning } from './check-events';
import type { DateCheck, ImportIgnoreReason, TypeCheck } from './check-scope';
import type { CheckedSource, SourceWarning } from './check-sources';
import type { ResearchEvent } from './format';

/** The format 1.0 key of a text of the event itself that a warning names (CL-IMP-02, CL-IMP-07). */
export type EventTextField = 'description' | 'unverified_note' | 'detail';

// A source that the import would not keep, with its 1-based position and its cause (IMP-14).
type SourceDrop = Extract<SourceWarning, Readonly<{ kind: 'source_dropped' }>>;

// The description kept, trimmed, or the defects that refuse the event, with its warnings (IMP-13).
type DescriptionCheck =
  | Readonly<{ ok: true; value: string; warnings: readonly ImportWarning[] }>
  | Readonly<{ ok: false; refusals: readonly ImportRefusal[]; warnings: readonly ImportWarning[] }>;

/**
 * Every problem that the checks of IMP-11 to IMP-14 find on one event, none hidden by
 * another: the reasons to ignore it, of its type then of its public date, at most one
 * each; its refusals, in the order of the import (type, public date, description, then no
 * valid source and the sources published too early); the sources dropped, with their
 * positions and causes; and every source kept, oldest first and not cut at
 * `backtests.maxSourcesPerEvent`. With them, what the import's checks take further: the
 * verdicts on the type and on the public date, the description check, every warning of
 * `checkSources` in the order of the sources, and the refusals of the sources alone.
 */
export type EventPartChecks = Readonly<{
  ignoreReasons: readonly ImportIgnoreReason[];
  refusals: readonly ImportRefusal[];
  droppedSources: readonly SourceDrop[];
  keptSources: readonly CheckedSource[];
  type: TypeCheck;
  publicDate: DateCheck;
  description: DescriptionCheck;
  sourceWarnings: readonly SourceWarning[];
  sourceRefusals: readonly ImportRefusal[];
}>;

/** The one warning or refusal when its check raises it, none otherwise (IMP-13 to IMP-15). */
export const when = <T>(isGiven: boolean, item: T): readonly T[] => (isGiven ? [item] : []);

/** The warning of a possible statistic in a text of the event (CL-IMP-03). */
export function statisticsWarning(text: string, field: EventTextField): readonly ImportWarning[] {
  return when(hasPossibleStatistics(text), { kind: 'possible_statistics', field });
}

/** The warning of a possible citation marker in a text of the event (CL-IMP-07). */
export function markerWarning(text: string, field: EventTextField): readonly ImportWarning[] {
  return when(hasPossibleCitationMarker(text), { kind: 'possible_citation_marker', field });
}

/**
 * The description (IMP-13, DSN-24, CL-IMP-05): missing, longer than the maximum in code
 * points once trimmed, or holding a quotation mark of CL-DSN-03, it refuses the event; a
 * possible statistic or citation marker only warns (CL-IMP-03, CL-IMP-07).
 */
function checkDescription(text: string | undefined, maxLength: number): DescriptionCheck {
  if (text === undefined) {
    return { ok: false, refusals: [{ reason: 'description_missing' }], warnings: [] };
  }
  const refusals = checkText(text, maxLength).map((breach): ImportRefusal =>
    breach.kind === 'too_long'
      ? { reason: 'description_too_long', length: breach.length, maxLength }
      : { reason: 'description_quotation_mark', character: breach.character },
  );
  const warnings = [
    ...statisticsWarning(text, 'description'),
    ...markerWarning(text, 'description'),
  ];
  return refusals.length === 0
    ? { ok: true, value: text.trim(), warnings }
    : { ok: false, refusals, warnings };
}

/**
 * The sources of an event (IMP-14, CL-IMP-11, CL-IMP-16): checked one by one, the event
 * refused when none is kept or when one is published too far before its public date,
 * once that date is read, even when it puts the event outside the request; the sources
 * kept, oldest first.
 */
function checkEventSources(
  event: ResearchEvent,
  context: EventCheckContext,
): Readonly<{
  kept: readonly CheckedSource[];
  warnings: readonly SourceWarning[];
  refusals: readonly ImportRefusal[];
}> {
  const { kept, warnings } = checkSources(event.sources, context.sourceRules);
  const reading = event.publicDate;
  const tooEarly = reading.ok
    ? kept.filter(({ publicationDate }) =>
        isTooEarly(publicationDate, reading.date, context.maxSourceLeadDays),
      )
    : [];
  const refusals: readonly ImportRefusal[] = [
    ...when(kept.length === 0, { reason: 'no_valid_source' } satisfies ImportRefusal),
    ...tooEarly.map(({ position }): ImportRefusal => ({
      reason: 'source_before_public_date',
      sourcePosition: position,
    })),
  ];
  return { kept: oldestFirst(kept), warnings, refusals };
}

/**
 * Every problem of the event at its 1-based position under the checks of IMP-11 to
 * IMP-14, without stopping at a reason to ignore it (IMP-32): the reasons of its type and
 * of its public date (IMP-11, IMP-12), its refusals in the import's order (IMP-11 to
 * IMP-14, H-IMP-01), the sources dropped and every source kept, oldest first and not cut
 * (IMP-14, CL-IMP-16). The lead of a source over the public date is checked whenever that
 * date is read, even when it puts the event outside the request (CL-IMP-11). The import's
 * `checkEvents` is built on it, and so is the correction of a historical event, so that
 * both read the same checks.
 */
export function checkEventParts(
  event: ResearchEvent,
  position: number,
  context: EventCheckContext,
): EventPartChecks {
  const { type, publicDate } = checkScopeParts(event, position, context);
  const scope = [type, publicDate];
  const description = checkDescription(event.description, context.maxDescriptionLength);
  const sources = checkEventSources(event, context);
  return {
    ignoreReasons: scope.flatMap((part) => (part.kind === 'ignored' ? part.reason : [])),
    refusals: [
      ...scope.flatMap((part) => (part.kind === 'refused' ? [part.refusal] : [])),
      ...(description.ok ? [] : description.refusals),
      ...sources.refusals,
    ],
    droppedSources: sources.warnings.filter(
      (warning): warning is SourceDrop => warning.kind === 'source_dropped',
    ),
    keptSources: sources.kept,
    type,
    publicDate,
    description,
    sourceWarnings: sources.warnings,
    sourceRefusals: sources.refusals,
  };
}
