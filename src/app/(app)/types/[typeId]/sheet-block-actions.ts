'use server';

import { z } from 'zod';

import { eventTypes } from '@/lib/db';
import { releaseRejectedProposalArticles } from '@/lib/detection';
import { isLotActive } from '@/lib/navigation';
import { err, ok } from '@/lib/result';
import { reject, reopen } from '@/lib/taxonomy';
import { sentence } from '@/lib/wording';

import { decide, REASON_MISSING } from './decision-run';
import { COMMENT_FIELD, REASON_FIELD } from './sheet-block-fields';

import type { DecisionRun, DecisionState, DecisionTarget } from './decision-run';

// What a rejection form sends: a reason of the closed list, none when it names another
// value or none, and its optional comment, blank when absent.
const REJECTION_FIELDS = z.object({
  reason: z.enum(eventTypes.rejectionReason.enumValues).optional().catch(undefined),
  comment: z.string().catch(''),
});

type RejectionReason = NonNullable<z.infer<typeof REJECTION_FIELDS>['reason']>;

/**
 * The composition of a rejection (module map section 1.7, TAX-13): the proposal rejected,
 * then, from Lot 2, the articles linked to it made not relevant (TAX-19, DET-36), whatever
 * its origin, since detection links an article to any pending proposal that it matches. A
 * refused rejection releases nothing, and a refused release leaves nothing rejected.
 */
function rejection(reason: RejectionReason, comment: string): DecisionRun {
  return async (tx, { typeId, expectedVersion }) => {
    const rejected = await reject(tx, typeId, { reason, comment, expectedVersion });
    if (!rejected.ok || !isLotActive(2)) {
      return rejected;
    }
    const released = await releaseRejectedProposalArticles(tx, typeId);
    return released.ok ? rejected : released;
  };
}

/**
 * Rejects a proposal from its sheet once the owner confirmed it (TAX-10, TAX-13,
 * CL-TAX-11, CL-TAX-16): the reason chosen in the closed list and the optional comment,
 * if the proposal is still at the version that the page showed (CL-IHM-18). A form without
 * a reason is refused on its field before anything is read; a refusal keeps the owner's
 * input with what to put right, or shows the type as it now stands. The rejection erases
 * the illustration sources, releases from Lot 2 the articles linked to the proposal (DET-36)
 * and records no recalculation, so no run is requested.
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
    reason === undefined ? err(REASON_MISSING) : ok(rejection(reason, comment)),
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
