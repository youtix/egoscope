// The sources of a correction of a historical event that passes its checks (IMP-32), as
// `events.applyCorrection` takes them, and the public date as `events` stores it, which the
// dates of the sources share. They sit apart from historical-checks.ts only to keep each
// file within the size limits.
import { toEpochMs, toIsoDate } from '@/lib/time';

import { unchangedSources } from './correction-causes';

import type {
  CheckedSource,
  EventPartChecks,
  ExchangeDate,
  ResearchEvent,
} from '@/lib/ai-exchange';
import type { CorrectedSource, HistoricalEvent, PublicDate } from '@/lib/events';

/** A date that the checks accepted, as `events` stores it (CL-IMP-09). */
export function publicDateOf(date: ExchangeDate): PublicDate {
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
export function correctionSources(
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
