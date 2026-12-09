// The quality indicators of the detection (DET-56, CL-DET-24): the counts that judge it
// over a chosen period, split by provider and model. Nothing is stored: they are derived
// at each read, and a dismissal's position against the game too (CL-DET-15).
import 'server-only';

import { and, asc, eq, gte, lt, or, sql } from 'drizzle-orm';

import {
  articleAttachments,
  classificationFacts,
  classificationResults,
  eventCorrections,
  events,
  eventStatusChanges,
  eventTypes,
} from '@/lib/db';
import { expectedGame } from '@/lib/games';
import { caseOfEvent } from '@/lib/sensitivity';
import { isPostTipOff } from '@/lib/stats-engine';
import { toEpochMs } from '@/lib/time';

import type { DetectionPeriod } from './runs';
import type { Database, Transaction } from '@/lib/db';
import type { DismissalReason } from '@/lib/events';
import type { TipOffGames } from '@/lib/stats-engine';
import type { PgColumn } from 'drizzle-orm/pg-core';

type Executor = Database | Transaction;

// The corrected field that records a rescue (DET-49, CL-DET-24).
const RESCUED_FIELD = 'rescued';

/** What the indicators count of one kind of dismissal: before or after the game's tip-off (CL-DET-15). */
export type DismissalCount = Readonly<{
  reason: DismissalReason;
  beforeTipOff: number;
  afterTipOff: number;
}>;

/**
 * The indicators of one model, the stored `model_id` taken whole (DET-56, A-8); `null` is
 * the owner's own classification, which no model made.
 */
export type ModelIndicators = Readonly<{
  modelId: string | null;
  eventsDetected: number;
  dismissals: readonly DismissalCount[];
  corrections: number;
  rescues: number;
  proposalsSubmitted: number;
}>;

/**
 * The model of a detected event: the one that gave the earliest model answer of the
 * facts that attached to the event or that a rescue made superseded into it (DET-53,
 * DET-56); null when only the owner classified it.
 */
function modelOfEvent(db: Executor) {
  const attachedOrSuperseded = or(
    eq(articleAttachments.playerEventId, events.id),
    eq(classificationFacts.supersededIntoEventId, events.id),
  );
  const model = db
    .select({ modelId: classificationResults.modelId })
    .from(classificationResults)
    .innerJoin(
      classificationFacts,
      eq(classificationFacts.classificationResultId, classificationResults.id),
    )
    .leftJoin(
      articleAttachments,
      eq(articleAttachments.classificationFactId, classificationFacts.id),
    )
    .where(and(eq(classificationResults.origin, 'model'), attachedOrSuperseded))
    .orderBy(asc(classificationResults.classifiedAt), asc(classificationResults.id))
    .limit(1);
  return sql<string | null>`(${model})`;
}

/** The model of a proposal: the earliest answer with a fact of kind `new_type` for it (DET-56, CL-DET-24). */
function modelOfProposal(db: Executor) {
  const model = db
    .select({ modelId: classificationResults.modelId })
    .from(classificationFacts)
    .innerJoin(
      classificationResults,
      eq(classificationResults.id, classificationFacts.classificationResultId),
    )
    .where(
      and(
        eq(classificationFacts.kind, 'new_type'),
        eq(classificationFacts.eventTypeId, eventTypes.id),
      ),
    )
    .orderBy(asc(classificationResults.classifiedAt), asc(classificationFacts.id))
    .limit(1);
  return sql<string | null>`(${model})`;
}

const inPeriod = (column: PgColumn, period: DetectionPeriod) =>
  and(gte(column, new Date(period.from)), lt(column, new Date(period.to)));

/** The models of the detected events created in the period, one per event (DET-56, CL-DET-24). */
async function createdModels(db: Executor, period: DetectionPeriod) {
  const rows = await db
    .select({ model: modelOfEvent(db) })
    .from(events)
    .where(and(eq(events.origin, 'detected'), inPeriod(events.createdAt, period)));
  return rows.map(({ model }) => model);
}

/** The fields and models of the corrections made in the period to detected events, rescues included. */
async function correctedModels(db: Executor, period: DetectionPeriod) {
  return db
    .select({ field: eventCorrections.field, model: modelOfEvent(db) })
    .from(eventCorrections)
    .innerJoin(events, eq(events.id, eventCorrections.playerEventId))
    .where(and(eq(events.origin, 'detected'), inPeriod(eventCorrections.correctedAt, period)));
}

/** The models of the type proposals that detection transmitted in the period (DET-56, CL-DET-24). */
async function proposalModels(db: Executor, period: DetectionPeriod) {
  const rows = await db
    .select({ model: modelOfProposal(db) })
    .from(eventTypes)
    .where(and(eq(eventTypes.origin, 'detection'), inPeriod(eventTypes.createdAt, period)));
  return rows.map(({ model }) => model);
}

type Dismissal = Readonly<{
  eventId: number;
  playerId: string;
  referenceAt: Date;
  changedAt: Date;
  reason: DismissalReason;
  model: string | null;
}>;

/** The dismissals of detected events recorded in the period, with the model of each event. */
async function dismissals(db: Executor, period: DetectionPeriod): Promise<readonly Dismissal[]> {
  return db
    .select({
      eventId: events.id,
      playerId: events.playerId,
      referenceAt: sql<Date>`${events.referenceAt}`.mapWith(events.createdAt),
      changedAt: eventStatusChanges.changedAt,
      reason: sql<DismissalReason>`${eventStatusChanges.dismissalReason}`,
      model: modelOfEvent(db),
    })
    .from(eventStatusChanges)
    .innerJoin(events, eq(events.id, eventStatusChanges.playerEventId))
    .where(
      and(
        eq(events.origin, 'detected'),
        eq(eventStatusChanges.toStatus, 'dismissed'),
        inPeriod(eventStatusChanges.changedAt, period),
      ),
    );
}

/**
 * The games a dismissal is placed against: the scheduled start of the measured game of
 * the event's case once established, else of the expected game after the event's
 * reference instant, which is read only when the measured game is not (CL-DET-15).
 */
async function tipOffGamesOf(db: Executor, dismissal: Dismissal): Promise<TipOffGames> {
  const found = await caseOfEvent(db, dismissal.eventId);
  const measuredGameStartAt = found?.measuredGame?.scheduledStartAt ?? null;
  if (measuredGameStartAt !== null) {
    return { measuredGameStartAt, expectedGameStartAt: null };
  }
  const expected = await expectedGame(
    db,
    dismissal.playerId,
    toEpochMs(dismissal.referenceAt.getTime()),
  );
  return { measuredGameStartAt, expectedGameStartAt: expected?.game.scheduledStartAt ?? null };
}

const compareText = (left: string, right: string): number => left.localeCompare(right, 'en');

function countBy(models: readonly (string | null)[]): ReadonlyMap<string | null, number> {
  const counts = new Map<string | null, number>();
  for (const model of models) {
    counts.set(model, (counts.get(model) ?? 0) + 1);
  }
  return counts;
}

/** The reasons of the dismissals of one model, in the order of their codes, each with its counts before and after tip-off. */
function dismissalCounts(
  placed: readonly PlacedDismissal[],
  model: string | null,
): readonly DismissalCount[] {
  const mine = placed.filter((dismissal) => dismissal.model === model);
  return [...new Set(mine.map(({ reason }) => reason))].toSorted(compareText).map((reason) => {
    const ofReason = mine.filter((dismissal) => dismissal.reason === reason);
    const afterTipOff = ofReason.filter(({ isAfter }) => isAfter).length;
    return { reason, beforeTipOff: ofReason.length - afterTipOff, afterTipOff };
  });
}

type PlacedDismissal = Dismissal & Readonly<{ isAfter: boolean }>;

/** Each dismissal with its position against the game: after tip-off or not (CL-DET-15). */
async function placeDismissals(
  db: Executor,
  dismissed: readonly Dismissal[],
): Promise<readonly PlacedDismissal[]> {
  return Promise.all(
    dismissed.map(async (dismissal) => ({
      ...dismissal,
      isAfter: isPostTipOff(
        toEpochMs(dismissal.changedAt.getTime()),
        await tipOffGamesOf(db, dismissal),
      ),
    })),
  );
}

/**
 * The quality indicators of the detection over a period, one row per provider and model
 * ID, in the order of the stored value and the owner's own classification last (DET-56,
 * CA-DET-33, CL-DET-24): the events detected, by their creation instant; the dismissals,
 * by their instant, with their reason and their position against the measured game's
 * scheduled start, else the expected game's (CL-DET-15); the corrections and the rescues,
 * by theirs; and the proposals, by their transmission instant. The detection confidence
 * is the model's self-assessment, not a probability (DET-25).
 */
export async function qualityIndicators(
  db: Executor,
  period: DetectionPeriod,
): Promise<readonly ModelIndicators[]> {
  const [created, corrected, proposed, dismissed] = await Promise.all([
    createdModels(db, period),
    correctedModels(db, period),
    proposalModels(db, period),
    dismissals(db, period),
  ]);
  const placed = await placeDismissals(db, dismissed);
  const rescued = corrected.filter(({ field }) => field === RESCUED_FIELD);
  const tallies = {
    detected: countBy(created),
    corrected: countBy(
      corrected.filter(({ field }) => field !== RESCUED_FIELD).map(({ model }) => model),
    ),
    rescued: countBy(rescued.map(({ model }) => model)),
    proposed: countBy(proposed),
  };
  const models = new Set([
    ...Object.values(tallies).flatMap((counts) => [...counts.keys()]),
    ...placed.map(({ model }) => model),
  ]);
  const named = [...models].filter((model) => model !== null).toSorted(compareText);
  return (models.has(null) ? [...named, null] : named).map((modelId) => ({
    modelId,
    eventsDetected: tallies.detected.get(modelId) ?? 0,
    dismissals: dismissalCounts(placed, modelId),
    corrections: tallies.corrected.get(modelId) ?? 0,
    rescues: tallies.rescued.get(modelId) ?? 0,
    proposalsSubmitted: tallies.proposed.get(modelId) ?? 0,
  }));
}
