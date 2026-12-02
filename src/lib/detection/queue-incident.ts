// The one classification incident of the language model, which detection opens when a
// run stops with eligible items left, updates when the cause changes and closes once no
// item is eligible, and what Home, the status screen and the incident say of the queue
// (DET-11, CL-DET-04, CL-DET-05). Split from queue.ts for its size.
import 'server-only';

import { and, countDistinct, eq, isNotNull } from 'drizzle-orm';

import { articleParts, classificationIncidentDetails } from '@/lib/db';
import { close, open, updateQuotaCauses } from '@/lib/incidents';
import { getParam } from '@/lib/params';
import { localOccurrenceInstant, now, toEpochMs, userDay } from '@/lib/time';
import { sentence } from '@/lib/wording';

import { eligibleCount, nextDueAt, openIncident, quotaResetAt, readQueue } from './queue';

import type { PlayerGame } from './queue';
import type { Database, Transaction } from '@/lib/db';
import type { QuotaIncidentCause } from '@/lib/incidents';
import type { ProviderName } from '@/lib/language-model';
import type { EpochMs } from '@/lib/time';

type Reader = Database | Transaction;

/** The queue as Home and the status screen count it (TRV-46, CL-DET-04). */
export type QueueSummary = Readonly<{
  eligible: number;
  failed: number;
  nextResumptionAt: EpochMs | null;
}>;

/** The nearest game of the queue's players, or the sentence that none is known (CL-DET-05). */
export type NearestPlayer =
  (PlayerGame & Readonly<{ kind: 'game' }>) | Readonly<{ kind: 'none_known'; text: string }>;

/**
 * The open classification incident as the screen and its message state it (DET-11,
 * CL-DET-05): its cause, the current number of eligible items, the nearest player and
 * the planned resumption.
 */
export type ClassificationIncidentSummary = Readonly<{
  incidentId: number;
  cause: QuotaIncidentCause;
  openedAt: EpochMs;
  eligible: number;
  nearest: NearestPlayer;
  plannedResumptionAt: EpochMs;
}>;

// The incident of the language model's quota, the classification incident (CL-DET-04).
const CLASSIFICATION_INCIDENT = { kind: 'quota_reached', serviceRole: 'language_model' } as const;
const DAY_MS = 86_400_000;
// The days searched for the next collection pass: today, then two more, so that a day
// of 25 hours still leaves a later day (TRV-70).
const COLLECTION_DAYS = [0, 1, 2] as const;

/**
 * Records, in the caller's transaction `tx`, that a run of `detection` or
 * `classification-resume` stopped submitting for `cause` with eligible items left
 * (DET-11, CL-DET-04): opens the one classification incident, with the number of
 * eligible items in its details and its cause, emitting its fact for the pass `passId`;
 * while it is open, a new cause joins its causes and becomes its current one, without a
 * new incident or message. With no eligible item left, nothing is recorded. Gives the
 * incident's id, or null.
 */
export async function recordStop(
  tx: Transaction,
  cause: QuotaIncidentCause,
  passId?: string,
): Promise<number | null> {
  const waitingArticles = await eligibleCount(tx);
  if (waitingArticles === 0) {
    return null;
  }
  const kept = await openIncident(tx);
  const incidentId =
    kept === null
      ? await open(
          tx,
          { ...CLASSIFICATION_INCIDENT, quotaCauses: [cause], waitingArticles },
          passId,
        )
      : await updateQuotaCauses(tx, CLASSIFICATION_INCIDENT.serviceRole, [
          cause,
          ...kept.quotaCauses.filter((other) => other !== cause),
        ]);
  if (incidentId !== null) {
    await tx
      .insert(classificationIncidentDetails)
      .values({ incidentId, cause })
      .onConflictDoUpdate({ target: classificationIncidentDetails.incidentId, set: { cause } });
  }
  return incidentId;
}

/**
 * Closes, in the caller's transaction `tx`, the classification incident at the end of a
 * run after which no item is eligible, failed items aside, emitting its fact for the pass
 * `passId` (DET-11, CL-DET-04). Gives the closed incident's id, or null.
 */
export async function closeIfEmpty(tx: Transaction, passId?: string): Promise<number | null> {
  return (await eligibleCount(tx)) === 0 ? close(tx, CLASSIFICATION_INCIDENT, passId) : null;
}

/** The next scheduled collection pass at or after `at`, at the `collection.times` of the owner's zone (COL-12, CL-DET-04). */
async function nextCollectionAt(db: Reader, at: EpochMs): Promise<EpochMs> {
  const zone = await getParam(db, 'display.timeZone');
  const times = await getParam(db, 'collection.times');
  const passes = COLLECTION_DAYS.flatMap((offset) => {
    const day = userDay(toEpochMs(at + offset * DAY_MS), zone);
    return times.map((time) => localOccurrenceInstant(day, time, zone));
  });
  return toEpochMs(Math.min(...passes.filter((pass) => pass >= at)));
}

/**
 * When the queue is planned to resume at `at` (CL-DET-05, CL-DET-04): at the quota reset
 * of a provider of `chain` when the incident is open for it and the reset is known, the
 * resume task being due at that reset at the latest; otherwise at the next run of the
 * resume task or of a collection pass, whichever comes first.
 */
async function plannedResumptionAt(
  db: Reader,
  chain: readonly ProviderName[],
  at: EpochMs,
): Promise<EpochMs> {
  const reset = await quotaResetAt(db, chain);
  if (reset !== null) {
    return reset;
  }
  const resumeAt = await nextDueAt(db, chain);
  const collectionAt = await nextCollectionAt(db, at);
  return resumeAt === null ? collectionAt : toEpochMs(Math.min(resumeAt, collectionAt));
}

/**
 * The queue as Home and the status screen show it (TRV-46, CL-DET-04): the eligible
 * items, the items holding a failed part, and while an item is eligible, when the queue
 * is planned to resume, `chain` being the providers of the language model's chain.
 */
export async function queueSummary(
  db: Reader,
  chain: readonly ProviderName[],
): Promise<QueueSummary> {
  const eligible = await eligibleCount(db);
  const [failed] = await db
    .select({ count: countDistinct(articleParts.articleId) })
    .from(articleParts)
    .where(and(eq(articleParts.status, 'pending'), isNotNull(articleParts.classificationFailedAt)));
  return {
    eligible,
    failed: failed?.count ?? 0,
    nextResumptionAt: eligible === 0 ? null : await plannedResumptionAt(db, chain, now()),
  };
}

/** The player whose next game starts first, the first in name order on a tie, or the sentence that none is known. */
function nearestOf(games: readonly PlayerGame[]): NearestPlayer {
  let nearest: PlayerGame | null = null;
  for (const entry of games) {
    if (nearest === null || entry.game.scheduledStartAt < nearest.game.scheduledStartAt) {
      nearest = entry;
    }
  }
  return nearest === null
    ? { kind: 'none_known', text: sentence('detection.noKnownNextGame') }
    : { kind: 'game', ...nearest };
}

/**
 * The open classification incident as its screen and message state it, or null while
 * none is open (DET-11, CL-DET-05): its current cause; the current number of eligible
 * items; the nearest player, among the active players of the eligible items the one
 * whose next game starts first, with that game, or the sentence that none is known; and
 * the planned resumption, `chain` being the providers of the language model's chain.
 */
export async function classificationIncidentSummary(
  db: Reader,
  chain: readonly ProviderName[],
): Promise<ClassificationIncidentSummary | null> {
  const incident = await openIncident(db);
  if (incident === null) {
    return null;
  }
  const at = now();
  const { eligible, games } = await readQueue(db, at);
  return {
    incidentId: incident.id,
    cause: incident.cause,
    openedAt: incident.openedAt,
    eligible: eligible.length,
    nearest: nearestOf(games),
    plannedResumptionAt: await plannedResumptionAt(db, chain, at),
  };
}
