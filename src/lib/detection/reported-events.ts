// The historical events that facts already reported by a backtest matched (DET-58), as the
// not-relevant list shows them, with whether each one already cites the article that
// reported the fact again (CL-IMP-14).
import 'server-only';

import { eq, inArray } from 'drizzle-orm';

import { events, eventSources } from '@/lib/db';
import { cleanLink } from '@/lib/stats-engine';
import { toIsoDate } from '@/lib/time';

import type { Reader } from './queries';
import type { IsoDate } from '@/lib/time';

/** The historical event that a fact already reported by a backtest matched (DET-58). */
export type ReportedEvent = Readonly<{
  eventId: number;
  /** The version that a correction of the event expects (CL-IHM-18). */
  rowVersion: number;
  referenceDateOn: IsoDate;
  description: string;
  /** Whether a source of the event has the article's link, both cleaned (CL-IMP-14). */
  isSourced: boolean;
}>;

/** The matched event of a fact, as the article `link` reported it, or null. */
type ReportedEventOf = (eventId: number | null, link: string) => ReportedEvent | null;

/** The events `eventIds`, one row per source, in one statement, and none for no identifier. */
async function eventRows(db: Reader, eventIds: readonly number[]) {
  if (eventIds.length === 0) {
    return [];
  }
  return db
    .select({
      eventId: events.id,
      rowVersion: events.rowVersion,
      referenceDateOn: events.referenceDateOn,
      description: events.description,
      cleanedUrl: eventSources.cleanedUrl,
    })
    .from(events)
    .leftJoin(eventSources, eq(eventSources.playerEventId, events.id))
    .where(inArray(events.id, [...eventIds]));
}

/**
 * Reads at once the historical events that the facts of a page matched, with the cleaned
 * links of their sources (DET-58, CL-IMP-14): the answer gives each fact its event, and
 * null for a fact that matched none or whose event was deleted since. `eventIds` holds one
 * identifier or null per fact. One statement, or none when no fact matched an event.
 */
export async function reportedEvents(
  db: Reader,
  eventIds: readonly (number | null)[],
): Promise<ReportedEventOf> {
  const matched = new Set(eventIds.filter((id) => id !== null));
  const rows = await eventRows(db, [...matched]);
  const sourcesOf = Map.groupBy(rows, (row) => row.eventId);
  return (eventId, link) => {
    const sources = (eventId === null ? undefined : sourcesOf.get(eventId)) ?? [];
    const [event] = sources;
    if (event === undefined) {
      return null;
    }
    const cleaned = cleanLink(link);
    return {
      eventId: event.eventId,
      rowVersion: event.rowVersion,
      // A historical event is always dated (`events_historical_check`).
      referenceDateOn: toIsoDate(String(event.referenceDateOn)),
      description: event.description,
      isSourced: sources.some(({ cleanedUrl }) => cleanedUrl === cleaned),
    };
  };
}
