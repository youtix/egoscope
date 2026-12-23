'use server';

import { z } from 'zod';

import { getDb } from '@/lib/db';
import { ok } from '@/lib/result';
import { requestRun } from '@/lib/scheduler';
import { registry } from '@/lib/tasks';
import { withdrawType as withdraw } from '@/lib/taxonomy';
import { sentence } from '@/lib/wording';

import { decide } from './decision-run';
import { REASON_FIELD } from './sheet-block-fields';

import type { DecisionState, DecisionTarget } from './decision-run';

// What a withdrawal form sends: the reason that the owner typed, blank when absent, which
// the withdrawal itself judges (CL-TAX-11).
const WITHDRAWAL_FIELDS = z.object({ reason: z.string().catch('') });

/**
 * Withdraws a validated type from its sheet with the reason that the owner typed (TAX-10,
 * TAX-31, CL-TAX-11), if it is still at the version that the page showed (CL-IHM-18). A
 * refusal keeps the owner's input with what to put right, or shows the type as it now
 * stands. Once the withdrawal and its full recalculation job are committed, and only then,
 * the recalculation is asked to run at once (CL-SEN-16, CL-SEN-17); what the form shows
 * does not depend on that request's answer.
 */
export async function withdrawTypeAction(
  target: DecisionTarget,
  formData: FormData,
): Promise<DecisionState> {
  const { reason } = WITHDRAWAL_FIELDS.parse({ reason: formData.get(REASON_FIELD) });
  const state = await decide(
    target,
    sentence('taxonomy.typeWithdrawn'),
    ok(async (tx, { typeId, expectedVersion }) =>
      withdraw(tx, typeId, { reason, expectedVersion }),
    ),
  );
  if (state.status === 'succeeded') {
    const database = await getDb();
    if (database.ok) {
      await requestRun(database.db, registry(), 'recalculation');
    }
  }
  return state;
}
