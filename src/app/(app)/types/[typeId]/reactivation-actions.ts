'use server';

import { proposedSupplements } from '@/lib/backtests';
import { getDb } from '@/lib/db';
import { ok } from '@/lib/result';
import { requestRun } from '@/lib/scheduler';
import { parseConfirmedPoints } from '@/lib/screen-parts';
import { registry } from '@/lib/tasks';
import { checklistFor, getType, reactivate, recordProposedSupplements } from '@/lib/taxonomy';
import { sentence } from '@/lib/wording';

import { decide } from './decision-run';

import type { DecisionState, DecisionTarget } from './decision-run';
import type { Transaction } from '@/lib/db';
import type { ChecklistPoint, Validated } from '@/lib/taxonomy';

/**
 * The points of the checklist of the stored type `typeId` that the form confirmed: the type
 * decides which points count, never the form (TAX-12, CL-TAX-20). None for a missing type,
 * which the reactivation refuses.
 */
async function confirmedPoints(
  tx: Transaction,
  typeId: string,
  formData: FormData,
): Promise<readonly ChecklistPoint[]> {
  const type = await getType(tx, typeId);
  return type === null ? [] : parseConfirmedPoints(formData, checklistFor(type), '');
}

/**
 * Records on the version in force how many supplements are proposed for the reactivated
 * research type, whatever each one offers (TAX-32, BKT-05, CL-BKT-25); a calendar-derived
 * type proposes none (CL-TAX-20).
 */
async function recordSupplements(tx: Transaction, { type, version }: Validated): Promise<void> {
  if (type.calendarDerivation !== null) {
    return;
  }
  const proposals = await proposedSupplements(tx, { eventTypeId: type.id });
  await recordProposedSupplements(tx, version.id, proposals.length);
}

/** Asks for the runs that a committed reactivation recorded: the derivation first, when it has one. */
async function requestRuns(isCalendarDerived: boolean): Promise<void> {
  const database = await getDb();
  if (!database.ok) {
    return;
  }
  if (isCalendarDerived) {
    await requestRun(database.db, registry(), 'calendar-derivation');
  }
  await requestRun(database.db, registry(), 'recalculation');
}

/**
 * Reactivates a withdrawn type from its sheet once the owner confirmed again every point of
 * its checklist (TAX-10, TAX-32, CL-TAX-11), if it is still at the version that the page
 * showed (CL-IHM-18), and records in the same transaction how many supplements are proposed
 * for a research type (BKT-05). A refusal keeps the checked boxes with the error of each
 * other one, or shows the type as it now stands. Once all is committed, and only then, the
 * derivation of a calendar-derived type (CL-TAX-19, CL-TAX-20) and the recalculation
 * (CL-SEN-16, CL-SEN-17) are asked to run at once; what the form shows does not depend on
 * the answers.
 */
export async function reactivateTypeAction(
  target: DecisionTarget,
  formData: FormData,
): Promise<DecisionState> {
  const reactivated = { isCalendarDerived: false };
  const state = await decide(
    target,
    sentence('taxonomy.typeReactivated'),
    ok(async (tx, { typeId, expectedVersion }) => {
      const confirmed = await confirmedPoints(tx, typeId, formData);
      const result = await reactivate(tx, typeId, { confirmed, expectedVersion });
      if (!result.ok) {
        return result;
      }
      await recordSupplements(tx, result.value);
      reactivated.isCalendarDerived = result.value.type.calendarDerivation !== null;
      return ok(result.value.type);
    }),
  );
  if (state.status === 'succeeded') {
    await requestRuns(reactivated.isCalendarDerived);
  }
  return state;
}
