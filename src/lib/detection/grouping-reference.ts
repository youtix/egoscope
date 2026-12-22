// What grouping recomputes on a detected event once its attachments change: its reference
// date and reference article (DET-30, DET-31, CL-DET-27), its detection confidence and
// classification origin (CL-DET-07), and the « datation à vérifier » mark (DET-32, CL-DET-06).
import 'server-only';

import { and, eq, ne } from 'drizzle-orm';

import {
  articleAttachments,
  articles,
  classificationFacts,
  classificationResults,
  pressSources,
} from '@/lib/db';
import { recomputeDetected, setDetectedStatus } from '@/lib/events';
import { gameLog } from '@/lib/games';
import { requestRecalculation } from '@/lib/sensitivity';
import { gameDayStart, startOfLocalDay, toEpochMs, toIsoDate } from '@/lib/time';

import { thresholdArticle } from './grouping-coverage';

import type { DatedArticle } from './grouping-coverage';
import type { Transaction } from '@/lib/db';
import type {
  ClassificationOrigin,
  DetectedEvent,
  DetectedReference,
  StoredEventMark,
} from '@/lib/events';
import type { Result } from '@/lib/result';
import type { CoverageThreshold } from '@/lib/taxonomy';
import type { EpochMs } from '@/lib/time';

/** The coverage threshold of each validated type that has one, by type identifier. */
export type Thresholds = ReadonlyMap<string, CoverageThreshold>;

/** What grouping knows of the detected event it refreshes: its identifier, its type and its reference date. */
export type RefreshedEvent = Pick<DetectedEvent, 'playerEventId' | 'eventTypeId' | 'referenceDate'>;

// One outlet suffices: the article that meets it first is the earliest (DET-30).
const EARLIEST: CoverageThreshold = { outlets: 1, days: 0 };

// The cause of the recalculation that a moved reference date calls for (DET-31,
// coordinator decision C-49).
const REFERENCE_MOVED = 'event_corrected_or_removed';

/** An article attached to the event, with what its fact and result give the event. */
type Attached = DatedArticle &
  Readonly<{
    confidence: number | null;
    origin: ClassificationOrigin;
    timingHintOn: string | null;
    outletTimeZone: string | null;
  }>;

/** The articles attached to the event `eventId`, with their facts, results and outlet zones. */
async function attachedArticles(tx: Transaction, eventId: number): Promise<readonly Attached[]> {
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
 * The article that would date the event (DET-30, CL-DET-27): for an event created at a
 * coverage threshold whose type still has one, the article at which its attached articles
 * first meet it; otherwise the earliest, the article collected first at one instant.
 */
function datingArticle(
  event: RefreshedEvent,
  attached: readonly Attached[],
  thresholds: Thresholds,
): Attached | null {
  const threshold = thresholds.get(event.eventTypeId);
  const isAtThreshold =
    threshold !== undefined && event.referenceDate.rule === 'coverage_threshold';
  return thresholdArticle(attached, isAtThreshold ? threshold : EARLIEST);
}

/** Makes `articleId` the one reference article of the event (DET-30, article_attachments_reference_uq). */
async function makeReference(tx: Transaction, eventId: number, articleId: number): Promise<void> {
  const ofEvent = eq(articleAttachments.playerEventId, eventId);
  await tx
    .update(articleAttachments)
    .set({ isReference: false })
    .where(and(ofEvent, ne(articleAttachments.articleId, articleId)));
  await tx
    .update(articleAttachments)
    .set({ isReference: true })
    .where(and(ofEvent, eq(articleAttachments.articleId, articleId)));
}

/** The highest confidence among the model's facts, none when every fact is the owner's (CL-DET-07). */
function confidenceOf(attached: readonly Attached[]): number | null {
  const confidences = attached.flatMap(({ origin, confidence }) =>
    origin === 'model' && confidence !== null ? confidence : [],
  );
  return confidences.length === 0 ? null : Math.max(...confidences);
}

/** The value of a write of `events` on the event that this transaction has just attached to, which cannot be refused. */
function saved<T>(result: Result<T, unknown>): T {
  if (!result.ok) {
    throw new Error(
      'A write of the detected event that grouping has just attached to was refused.',
    );
  }
  return result.value;
}

/** 00:00 of the hint's day in the outlet's zone, or in US Eastern time when it has none (CL-DET-06). */
function hintStart({ timingHintOn, outletTimeZone }: Attached): readonly EpochMs[] {
  if (timingHintOn === null) {
    return [];
  }
  const day = toIsoDate(timingHintOn);
  return [outletTimeZone === null ? gameDayStart(day) : startOfLocalDay(day, outletTimeZone)];
}

/**
 * Sets each of `marks` on the detected event that grouping has just created or attached
 * to, through `events` (DET-21, DET-32, CL-DET-10): a mark set or lifted before stays as it
 * is.
 */
export async function setMarks(
  tx: Transaction,
  event: Readonly<{ id: number; rowVersion: number }>,
  marks: readonly StoredEventMark[],
): Promise<void> {
  let version = event.rowVersion;
  for (const mark of marks) {
    const change = { expectedVersion: version, kind: 'set_mark', mark } as const;
    version = saved(await setDetectedStatus(tx, event.id, change)).event.rowVersion;
  }
}

/**
 * Sets « datation à vérifier » when an official game of the player's team starts at or
 * after 00:00 of the earliest timing hint of the attached facts and strictly before the
 * reference date (DET-32, STA-27, CL-DET-06): the first of his team's games after that
 * instant, whatever his participation. A mark already set or once lifted stays as it is,
 * since `events` never sets a lifted mark again; grouping never lifts one.
 */
async function markDatingToVerify(
  tx: Transaction,
  event: Readonly<{ id: number; playerId: string; rowVersion: number; reference: EpochMs }>,
  attached: readonly Attached[],
): Promise<void> {
  const starts = attached.flatMap((each) => hintStart(each));
  if (starts.length === 0) {
    return;
  }
  const [first] = await gameLog(tx, event.playerId, toEpochMs(Math.min(...starts) - 1));
  if (first === undefined || first.game.scheduledStartAt >= event.reference) {
    return;
  }
  await setMarks(tx, event, ['dating_to_verify']);
}

/**
 * Recomputes, in the caller's transaction, what the attachments of the detected `event`
 * give it (DET-30, DET-31, DET-32, CL-DET-06, CL-DET-07, CL-DET-27): the
 * reference date moves to the article that would date it only when that one is earlier,
 * never later by itself, and that article becomes the reference article; the detection
 * confidence is the highest of the model's facts and the origin `model` when one fact is
 * the model's; then « datation à vérifier » is set when its condition holds. When the
 * reference date moved, one recalculation job of the event's player and type is recorded
 * in the same transaction, since its case takes its reference instant from the event
 * (SEN-34, coordinator decision C-49); none otherwise.
 */
export async function refreshEvent(
  tx: Transaction,
  event: RefreshedEvent,
  thresholds: Thresholds,
): Promise<void> {
  const eventId = event.playerEventId;
  const attached = await attachedArticles(tx, eventId);
  const dating = datingArticle(event, attached, thresholds);
  const isEarlier = dating !== null && dating.at < event.referenceDate.at;
  if (isEarlier) {
    await makeReference(tx, eventId, dating.articleId);
  }
  const reference: DetectedReference = isEarlier
    ? { ...event.referenceDate, at: dating.at, precision: dating.precision }
    : event.referenceDate;
  const recomputed = saved(
    await recomputeDetected(tx, eventId, {
      reference,
      detectionConfidence: confidenceOf(attached),
      classificationOrigin: attached.some(({ origin }) => origin === 'model') ? 'model' : 'user',
    }),
  );
  const { id, playerId, rowVersion } = recomputed.event;
  if (isEarlier) {
    const scope = {
      kind: 'event_or_case_change',
      playerIds: [playerId],
      eventTypeIds: [event.eventTypeId],
    } as const;
    await requestRecalculation(tx, scope, REFERENCE_MOVED);
  }
  await markDatingToVerify(tx, { id, playerId, rowVersion, reference: reference.at }, attached);
}
