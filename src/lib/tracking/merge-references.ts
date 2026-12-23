// The tracking side of a merge of two detected events (DET-47, CL-SUI-16, tracking data model
// 1.8): the absorbed event's case, when it goes, leaves what `leaveCase` of `references.ts`
// keeps of every case that goes, then whatever names the absorbed event names the kept one.

import { count, eq, inArray } from 'drizzle-orm';

import { events, regroupingExits, trackedCaseDecisions } from '@/lib/db';
import { ok } from '@/lib/result';

import { leaveCase } from './references';

import type { Transaction } from '@/lib/db';
import type { Result } from '@/lib/result';
import type { CaseId, PlayerEventId } from '@/lib/stats-engine';

/** The case of the absorbed event and the kept event's own, when the first goes with the merge. */
type GoingCase = Readonly<{ absorbedCaseId: CaseId; keptCaseId: CaseId }>;

/**
 * The case that the merge removes, null when none goes (CL-SUI-16): the absorbed event's case
 * when that event is its only event and the kept event belongs to another case.
 */
async function goingCaseOf(
  tx: Transaction,
  from: Readonly<{ caseId: CaseId | null }>,
  into: Readonly<{ caseId: CaseId | null }>,
): Promise<GoingCase | null> {
  const absorbedCaseId = from.caseId;
  const keptCaseId = into.caseId;
  if (absorbedCaseId === null || keptCaseId === null || keptCaseId === absorbedCaseId) {
    return null;
  }
  const [held] = await tx
    .select({ total: count() })
    .from(events)
    .where(eq(events.caseId, absorbedCaseId));
  return held?.total === 1 ? { absorbedCaseId, keptCaseId } : null;
}

/** Repoints to the kept event the decisions and the regrouping exits about the absorbed one (CL-SUI-16). */
async function repoint(
  tx: Transaction,
  fromEventId: PlayerEventId,
  intoEventId: PlayerEventId,
): Promise<void> {
  await tx
    .update(trackedCaseDecisions)
    .set({ playerEventId: intoEventId })
    .where(eq(trackedCaseDecisions.playerEventId, fromEventId));
  await tx
    .update(regroupingExits)
    .set({ playerEventId: intoEventId })
    .where(eq(regroupingExits.playerEventId, fromEventId));
}

/**
 * The tracking side of a merge of the detected event `fromEventId` into `intoEventId`, which
 * `detection.correct` runs in its transaction after its own step and before the absorbed event
 * is erased (SUI-17, DET-47, CL-SUI-16, CL-SUI-19). When the absorbed event's case goes, it
 * leaves what every case that goes leaves, its exit tied to the kept event and its decisions
 * moved to the kept event's tracked case; then every decision and every regrouping exit about
 * the absorbed event, on any tracked case, names the kept one. The notifications side refuses
 * a merge before it: with an event that is gone, nothing is found and nothing is written.
 */
export async function moveEventReferences(
  tx: Transaction,
  fromEventId: PlayerEventId,
  intoEventId: PlayerEventId,
): Promise<Result<undefined, never>> {
  const rows = await tx
    .select({ id: events.id, caseId: events.caseId })
    .from(events)
    .where(inArray(events.id, [fromEventId, intoEventId]));
  const from = rows.find(({ id }) => id === fromEventId);
  const into = rows.find(({ id }) => id === intoEventId);
  if (from === undefined || into === undefined) {
    return ok(undefined);
  }
  const going = await goingCaseOf(tx, from, into);
  if (going !== null) {
    await leaveCase(tx, {
      caseId: going.absorbedCaseId,
      tieCandidates: [intoEventId],
      intoCaseId: going.keptCaseId,
    });
  }
  await repoint(tx, fromEventId, intoEventId);
  return ok(undefined);
}
