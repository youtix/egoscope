// What dates a detected event, its attached articles and the sources that the owner supplied
// together (DET-30, DET-48, CL-DET-26, CL-DET-27), with the detection confidence and the
// classification origin that its facts give it (CL-DET-07). Nothing here writes: whether the
// reference date may move is the caller's to judge (DET-31).
import 'server-only';

import { and, eq, isNotNull } from 'drizzle-orm';

import {
  articleAttachments,
  articles,
  classificationFacts,
  classificationResults,
  eventSources,
  pressSources,
} from '@/lib/db';
import { toEpochMs } from '@/lib/time';

import { thresholdArticle } from './grouping-coverage';

import type { DatedArticle } from './grouping-coverage';
import type { RefreshedEvent, Thresholds } from './grouping-reference';
import type { Transaction } from '@/lib/db';
import type { ClassificationOrigin, DetectedReference } from '@/lib/events';
import type { CoverageThreshold } from '@/lib/taxonomy';
import type { EpochMs } from '@/lib/time';

// One outlet suffices: the article that meets it first is the earliest (DET-30).
const EARLIEST: CoverageThreshold = { outlets: 1, days: 0 };

/** An article attached to the event, with what its fact and result give the event. */
export type Attached = DatedArticle &
  Readonly<{
    confidence: number | null;
    origin: ClassificationOrigin;
    timingHintOn: string | null;
    outletTimeZone: string | null;
  }>;

/** The instant that dates an event and its precision, with the article that gives it, null for an owner-supplied source. */
export type Dating = Readonly<{
  at: EpochMs;
  precision: DetectedReference['precision'];
  articleId: number | null;
}>;

/** What the articles and the owner-supplied sources of a detected event give it; `dating` is null when it has neither. */
export type EventDating = Readonly<{
  dating: Dating | null;
  detectionConfidence: number | null;
  classificationOrigin: ClassificationOrigin;
}>;

/** The articles attached to the event `eventId`, with their facts, results and outlet zones (DET-30, DET-32). */
export async function attachedArticles(
  tx: Transaction,
  eventId: number,
): Promise<readonly Attached[]> {
  const rows = await tx
    .select({
      articleId: articles.id,
      outletName: articles.outletName,
      at: articles.retainedPublishedAt,
      precision: articles.retainedPublishedAtPrecision,
      confidence: classificationFacts.detectionConfidence,
      origin: classificationResults.origin,
      timingHintOn: classificationFacts.timingHintOn,
      outletTimeZone: pressSources.outletTimeZone,
    })
    .from(articleAttachments)
    .innerJoin(articles, eq(articles.id, articleAttachments.articleId))
    .innerJoin(pressSources, eq(pressSources.id, articles.firstPressSourceId))
    .innerJoin(
      classificationFacts,
      eq(classificationFacts.id, articleAttachments.classificationFactId),
    )
    .innerJoin(
      classificationResults,
      eq(classificationResults.id, classificationFacts.classificationResultId),
    )
    .where(eq(articleAttachments.playerEventId, eventId));
  return rows.map((row) => ({ ...row, at: toEpochMs(row.at.getTime()) }));
}

/**
 * The earliest source that the owner supplied on the event, the one written first at one
 * instant (DET-48, CL-DET-26): a source of the owner's has a precision, and is then always
 * timed (`event_sources_publication_check`).
 */
async function earliestOwnerSource(tx: Transaction, eventId: number): Promise<Dating | null> {
  const [first] = await tx
    .select({ at: eventSources.publicationAt, precision: eventSources.publicationPrecision })
    .from(eventSources)
    .where(
      and(eq(eventSources.playerEventId, eventId), isNotNull(eventSources.publicationPrecision)),
    )
    .orderBy(eventSources.publicationAt, eventSources.id)
    .limit(1);
  return first === undefined || first.at === null || first.precision === null
    ? null
    : { at: toEpochMs(first.at.getTime()), precision: first.precision, articleId: null };
}

/**
 * The article that would date the event (DET-30, CL-DET-27): for an event created at a
 * coverage threshold whose type still has one, the article at which its attached articles
 * first meet it; otherwise the earliest, the article collected first at one instant.
 */
function datingArticle(
  event: RefreshedEvent,
  attached: readonly Attached[],
  thresholds: Thresholds,
): Dating | null {
  const threshold = thresholds.get(event.eventTypeId);
  const isAtThreshold =
    threshold !== undefined && event.referenceDate.rule === 'coverage_threshold';
  const article = thresholdArticle(attached, isAtThreshold ? threshold : EARLIEST);
  return article === null
    ? null
    : { at: article.at, precision: article.precision, articleId: article.articleId };
}

/** The highest confidence among the model's facts, none when every fact is the owner's (CL-DET-07). */
function confidenceOf(attached: readonly Attached[]): number | null {
  const confidences = attached.flatMap(({ origin, confidence }) =>
    origin === 'model' && confidence !== null ? confidence : [],
  );
  return confidences.length === 0 ? null : Math.max(...confidences);
}

/**
 * What would date the detected `event` as its attached articles and its owner-supplied
 * sources now stand, read in the caller's transaction and written nowhere (DET-30, DET-47,
 * DET-48): the earlier of the article that dates it (CL-DET-27) and of the owner's earliest
 * source, the article at the same instant, so that the event keeps a reference article. A
 * strictly earlier source wins for an event created at a coverage threshold too, and leaves
 * it no reference article. With it come the event's detection confidence, the highest of
 * the model's facts, and its origin, `model` once one fact is the model's (CL-DET-07).
 * The result may be later than the stored date: whether that date may move is the
 * caller's to judge, since only a detachment moves it later (DET-31).
 */
export async function datingOf(
  tx: Transaction,
  event: RefreshedEvent,
  thresholds: Thresholds,
): Promise<EventDating> {
  const attached = await attachedArticles(tx, event.playerEventId);
  const article = datingArticle(event, attached, thresholds);
  const source = await earliestOwnerSource(tx, event.playerEventId);
  const isSourceEarlier = source !== null && (article === null || source.at < article.at);
  return {
    dating: isSourceEarlier ? source : article,
    detectionConfidence: confidenceOf(attached),
    classificationOrigin: attached.some(({ origin }) => origin === 'model') ? 'model' : 'user',
  };
}
