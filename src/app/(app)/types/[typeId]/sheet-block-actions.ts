'use server';

import { z } from 'zod';

import { eventTypes } from '@/lib/db';
import { err, ok } from '@/lib/result';
import { reject, reopen } from '@/lib/taxonomy';
import { sentence } from '@/lib/wording';

import { decide, REASON_MISSING } from './decision-run';
import { COMMENT_FIELD, REASON_FIELD } from './sheet-block-fields';

import type { DecisionState, DecisionTarget } from './decision-run';

// What a rejection form sends: a reason of the closed list, none when it names another
// value or none, and its optional comment, blank when absent.
const REJECTION_FIELDS = z.object({
  reason: z.enum(eventTypes.rejectionReason.enumValues).optional().catch(undefined),
  comment: z.string().catch(''),
});

/**
 * Rejects a proposal from its sheet once the owner confirmed it (TAX-10, TAX-13,
 * CL-TAX-11, CL-TAX-16): the reason chosen in the closed list and the optional comment,
 * if the proposal is still at the version that the page showed (CL-IHM-18). A form without
 * a reason is refused on its field before anything is read; a refusal keeps the owner's
 * input with what to put right, or shows the type as it now stands. The rejection erases
 * the illustration sources and records no recalculation, so no run is requested.
 */
export async function rejectType(
  target: DecisionTarget,
  formData: FormData,
): Promise<DecisionState> {
  const { reason, comment } = REJECTION_FIELDS.parse({
    reason: formData.get(REASON_FIELD),
    comment: formData.get(COMMENT_FIELD),
  });
  return decide(
    target,
    sentence('taxonomy.proposalRejected'),
    reason === undefined
      ? err(REASON_MISSING)
      : ok(async (tx, { typeId, expectedVersion }) =>
          reject(tx, typeId, { reason, comment, expectedVersion }),
        ),
  );
}

/**
 * Reopens a rejected type from its sheet (TAX-10, TAX-14): it becomes a proposal again with
 * the sheet it had, if it is still at the version that the page showed (CL-IHM-18). It
 * records no recalculation, so no run is requested.
 */
export async function reopenType(target: DecisionTarget): Promise<DecisionState> {
  return decide(
    target,
    sentence('taxonomy.typeReopened'),
    ok(async (tx, { typeId, expectedVersion }) => reopen(tx, typeId, { expectedVersion })),
  );
}
