// The detected events that a research result is compared with (IMP-25, IMP-27, SUI-07): their
// press articles and the sources that the owner added, in one list that the comparison and
// the preview both read, and the form in which the correspondence compares them. It reads
// detection's tables through `@/lib/db`, since a module of Lot 1 imports none of Lot 2.
import 'server-only';

import { asc, eq, inArray } from 'drizzle-orm';

import { articleAttachments, articles } from '@/lib/db';
import { cleanLink } from '@/lib/stats-engine';
import { toEpochMs } from '@/lib/time';

import type { Database, Transaction } from '@/lib/db';
import type { DetectedEvent, PlayerEvent } from '@/lib/events';
import type { ComparedEvent } from '@/lib/stats-engine';
import type { EpochMs } from '@/lib/time';

/** A connection or the caller's transaction, to read through. */
type Reader = Database | Transaction;

/** A saved event as the correspondence compares it, with its identifier. */
export type SavedEvent = Readonly<{ playerEventId: number; compared: ComparedEvent }>;

/**
 * A source of a detected event, a press article or a source that the owner added: its place
 * in the event's list, from 1, its link as recorded and as compared (CL-IMP-14), and its
 * publication instant.
 */
export type DetectedSource = Readonly<{
  position: number;
  url: string;
  cleanedUrl: string;
  outlet: string | null;
  title: string | null;
  publishedAt: EpochMs;
}>;

/** Each of the detected events `events` with its sources, in one query, none for an empty list. */
async function withSources(
  db: Reader,
  events: readonly DetectedEvent[],
): Promise<readonly Readonly<{ event: DetectedEvent; sources: readonly DetectedSource[] }>[]> {
  if (events.length === 0) {
    return [];
  }
  const ids = events.map(({ playerEventId }) => playerEventId);
  const attached = await db
    .select({
      playerEventId: articleAttachments.playerEventId,
      url: articles.link,
      outlet: articles.outletName,
      title: articles.title,
      publishedAt: articles.retainedPublishedAt,
    })
    .from(articleAttachments)
    .innerJoin(articles, eq(articles.id, articleAttachments.articleId))
    .where(inArray(articleAttachments.playerEventId, ids))
    .orderBy(asc(articles.retainedPublishedAt), asc(articleAttachments.id));
  return events.map((event) => {
    const press = attached
      .filter((article) => article.playerEventId === event.playerEventId)
      .map(({ url, outlet, title, publishedAt }) => ({
        url,
        cleanedUrl: cleanLink(url),
        outlet,
        title,
        publishedAt: toEpochMs(publishedAt.getTime()),
      }));
    const added = event.sources.map(({ url, cleanedUrl, outlet, title, publicationDate }) => ({
      url,
      cleanedUrl,
      outlet,
      title,
      publishedAt: publicationDate.at,
    }));
    const sources = [...press, ...added].map((source, index) => ({
      position: index + 1,
      ...source,
    }));
    return { event, sources };
  });
}

/**
 * The sources of each of the detected events `events`, by its identifier (IMP-25, IMP-27,
 * DET-48): its press articles, by publication then by attachment, then the sources that the
 * owner added, in their order. One query for all the events, none for an empty list.
 */
export async function detectedSources(
  db: Reader,
  events: readonly DetectedEvent[],
): Promise<ReadonlyMap<number, readonly DetectedSource[]>> {
  const sourced = await withSources(db, events);
  return new Map(sourced.map(({ event, sources }) => [event.playerEventId, sources]));
}

/**
 * The detected events among `recorded`, the events of one player, as the correspondence
 * compares them (IMP-25, IMP-27, CL-IMP-12, CL-IMP-14): the dismissed ones too, each by its
 * reference instant and the cleaned links of all its sources.
 */
export async function detectedCandidates(
  db: Reader,
  recorded: readonly PlayerEvent[],
): Promise<readonly SavedEvent[]> {
  const detected = recorded.filter((event) => event.origin === 'detected');
  const sourced = await withSources(db, detected);
  return sourced.map(({ event, sources }) => ({
    playerEventId: event.playerEventId,
    compared: {
      playerId: event.playerId,
      eventTypeId: event.eventTypeId,
      origin: event.origin,
      referenceDate: { at: event.referenceDate.at },
      cleanedUrls: sources.map(({ cleanedUrl }) => cleanedUrl),
    },
  }));
}
