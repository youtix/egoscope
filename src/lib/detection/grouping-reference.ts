// What grouping writes on a detected event once its attachments change: its reference date
// and reference article (DET-30, DET-31, CL-DET-27), its detection confidence and
// classification origin (CL-DET-07), as `event-dating.ts` computes them, and the « datation à
// vérifier » mark (DET-32, CL-DET-06).
import 'server-only';

import { and, eq, ne } from 'drizzle-orm';

import { articleAttachments } from '@/lib/db';
import { recomputeDetected, setDetectedStatus } from '@/lib/events';
import { gameLog } from '@/lib/games';
import { requestRecalculation } from '@/lib/sensitivity';
import { gameDayStart, startOfLocalDay, toEpochMs, toIsoDate } from '@/lib/time';

import { attachedArticles, datingOf } from './event-dating';

import type { Attached } from './event-dating';
import type { Transaction } from '@/lib/db';
import type { DetectedEvent, DetectedReference, StoredEventMark } from '@/lib/events';
import type { Result } from '@/lib/result';
import type { CoverageThreshold } from '@/lib/taxonomy';
import type { EpochMs } from '@/lib/time';

/** The coverage threshold of each validated type that has one, by type identifier. */
export type Thresholds = ReadonlyMap<string, CoverageThreshold>;

/** What grouping knows of the detected event it refreshes: its identifier, its type and its reference date. */
export type RefreshedEvent = Pick<DetectedEvent, 'playerEventId' | 'eventTypeId' | 'referenceDate'>;

// The cause of the recalculation that a moved reference date calls for (DET-31,
// coordinator decision C-49).
const REFERENCE_MOVED = 'event_corrected_or_removed';

/**
 * Makes `articleId` the one reference article of the event, in the caller's transaction, or
 * leaves the event without one when it is null, as when a source that the owner supplied
 * dates it (DET-30, DET-31, DET-47, DET-48, article_attachments_reference_uq).
 */
export async function setReferenceArticle(
  tx: Transaction,
  eventId: number,
  articleId: number | null,
): Promise<void> {
  const ofEvent = eq(articleAttachments.playerEventId, eventId);
  const otherArticles =
    articleId === null ? undefined : ne(articleAttachments.articleId, articleId);
  await tx
    .update(articleAttachments)
    .set({ isReference: false })
    .where(and(ofEvent, otherArticles));
  if (articleId !== null) {
    await tx
      .update(articleAttachments)
      .set({ isReference: true })
      .where(and(ofEvent, eq(articleAttachments.articleId, articleId)));
  }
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
 * Sets « datation à vérifier » on the detected `event`, dated at `reference`, in the
 * caller's transaction, from the articles attached to it: when an official game of the
 * player's team starts at or after 00:00 of the earliest timing hint of the attached facts
 * and strictly before `reference` (DET-32, STA-27, CL-DET-06), the first of that team's
 * games after that instant, whatever the player's participation. A mark already set or once
 * lifted stays as it is, since `events` never sets a lifted mark again; this never lifts one.
 */
export async function markDatingToVerify(
  tx: Transaction,
  event: Readonly<{ id: number; playerId: string; rowVersion: number; reference: EpochMs }>,
): Promise<void> {
  const attached = await attachedArticles(tx, event.id);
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
 * Recomputes, in the caller's transaction, what the attachments and the owner-supplied
 * sources of the detected `event` give it (DET-30, DET-31, DET-32, DET-48, CL-DET-06,
 * CL-DET-07, CL-DET-27): the reference date moves to what `datingOf` finds only when that
 * is earlier, never later by itself, and the article that then dates the event becomes its
 * reference article, none when an owner-supplied source does; the detection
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
  const { dating, ...given } = await datingOf(tx, event, thresholds);
  const isEarlier = dating !== null && dating.at < event.referenceDate.at;
  if (isEarlier) {
    await setReferenceArticle(tx, eventId, dating.articleId);
  }
  const reference: DetectedReference = isEarlier
    ? { ...event.referenceDate, at: dating.at, precision: dating.precision }
    : event.referenceDate;
  const recomputed = saved(await recomputeDetected(tx, eventId, { reference, ...given }));
  const { id, playerId, rowVersion } = recomputed.event;
  if (isEarlier) {
    const scope = {
      kind: 'event_or_case_change',
      playerIds: [playerId],
      eventTypeIds: [event.eventTypeId],
    } as const;
    await requestRecalculation(tx, scope, REFERENCE_MOVED);
  }
  await markDatingToVerify(tx, { id, playerId, rowVersion, reference: reference.at });
}
