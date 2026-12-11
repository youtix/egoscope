// The untraced move of a detected event's reference date and of what its sources give it:
// detection's own recomputation when an article attaches (DET-31, CL-DET-27), never an
// owner's correction, which `applyCorrection` traces (DET-52) and the quality indicators
// count against the model (DET-56). Detection writes it only through this (rule 7).
import 'server-only';

import { eq, sql } from 'drizzle-orm';

import { events } from '@/lib/db';
import { err, ok } from '@/lib/result';
import { now } from '@/lib/time';

import type { EventRow } from './types';
import type { ClassificationOrigin, DetectedReference } from './views';
import type { NoLongerExists, Transaction } from '@/lib/db';
import type { Result } from '@/lib/result';

/**
 * What a detected event's sources give it once recomputed: its reference instant with its
 * precision and rule (DET-30, DET-31, CL-DET-27), the highest detection confidence of its
 * model results, none when all are the owner's, and its classification origin (CL-DET-07).
 */
export type DetectedRecomputation = Readonly<{
  reference: DetectedReference;
  detectionConfidence: number | null;
  classificationOrigin: ClassificationOrigin;
}>;

/** Why a recomputation is refused: the event is gone, or is not a detected one. */
export type DetectedRecomputationRefusal = Readonly<{ kind: 'not_detected' }> | NoLongerExists;

/** The event as it now stands, and whether the recomputation changed it. */
export type DetectedRecomputed = Readonly<{ event: EventRow; changed: boolean }>;

const NO_LONGER_EXISTS: NoLongerExists = { kind: 'no_longer_exists' };
const NOT_DETECTED: DetectedRecomputationRefusal = { kind: 'not_detected' };

/** Whether `event` already holds every value of `next`. */
function isHeld(event: EventRow, next: DetectedRecomputation): boolean {
  const { reference } = next;
  return (
    event.referenceAt?.getTime() === reference.at &&
    event.referenceDatePrecision === reference.precision &&
    event.referenceDateRule === reference.rule &&
    event.detectionConfidence === next.detectionConfidence &&
    event.classificationOrigin === next.classificationOrigin
  );
}

/**
 * Writes, in the caller's transaction `tx`, what the sources of the detected event
 * `eventId` give it once detection recomputed them (DET-30, DET-31, CL-DET-07, CL-DET-27):
 * its reference instant, precision and rule, its detection confidence and its
 * classification origin. No correction row is written, since detection's recomputation
 * is no correction of the owner's (DET-52, DET-56); the event's version moves on by one,
 * so that a screen that read it before sees the change (CL-IHM-18), unless nothing
 * differs, which writes nothing. Refuses an event that is gone or is not a detected one.
 */
export async function recomputeDetected(
  tx: Transaction,
  eventId: number,
  next: DetectedRecomputation,
): Promise<Result<DetectedRecomputed, DetectedRecomputationRefusal>> {
  const [event] = await tx.select().from(events).where(eq(events.id, eventId)).for('update');
  if (event === undefined) {
    return err(NO_LONGER_EXISTS);
  }
  if (event.origin !== 'detected') {
    return err(NOT_DETECTED);
  }
  if (isHeld(event, next)) {
    return ok({ event, changed: false });
  }
  const [updated] = await tx
    .update(events)
    .set({
      referenceAt: new Date(next.reference.at),
      referenceDatePrecision: next.reference.precision,
      referenceDateRule: next.reference.rule,
      detectionConfidence: next.detectionConfidence,
      classificationOrigin: next.classificationOrigin,
      updatedAt: new Date(now()),
      rowVersion: sql`${events.rowVersion} + 1`,
    })
    .where(eq(events.id, eventId))
    .returning();
  if (updated === undefined) {
    throw new Error('The detected event locked for its recomputation is not readable.');
  }
  return ok({ event: updated, changed: true });
}
