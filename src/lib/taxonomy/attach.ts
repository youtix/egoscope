// The attach of a pending detection proposal as an occurrence of another entry of the
// do-not-repropose list (TAX-18, H-TAX-12): a rejection of the proposal as a duplicate.
import 'server-only';

import { eq, sql } from 'drizzle-orm';

import { eventTypes, typeOccurrences } from '@/lib/db';
import { changedElsewhere, err, ok } from '@/lib/result';

import { entryRefusal, lockedType } from './detection-proposals';
import { NO_LONGER_EXISTS, recordRejection } from './lifecycle';

import type { EntryRefusal } from './detection-proposals';
import type { EventTypeStatus } from './queries';
import type { EventTypeRow } from './types';
import type { NoLongerExists, Transaction } from '@/lib/db';
import type { ChangedElsewhere, Result } from '@/lib/result';

/** The owner's attach of a proposal as its screen sends it (H-TAX-12, CL-IHM-18). */
export type ProposalAttachment = Readonly<{
  /** The entry of the do-not-repropose list that takes the proposal's occurrences. */
  entryId: string;
  /** The `row_version` of the proposal that the screen showed. */
  expectedVersion: number;
}>;

/** Why a proposal cannot be attached as an occurrence of another entry (TAX-18, H-TAX-12). */
export type AttachRefusal =
  | NoLongerExists
  | Readonly<{ kind: 'not_proposed'; status: EventTypeStatus }>
  | ChangedElsewhere<EventTypeRow>
  | Readonly<{ kind: 'not_from_detection' }>
  | Readonly<{ kind: 'same_type' }>
  | Readonly<{ kind: 'invalid_entry'; refusal: EntryRefusal }>;

/** Why the detection proposal `proposal` cannot be attached to `entry`, if it cannot. */
function attachRefusal(
  proposal: EventTypeRow | undefined,
  entry: EventTypeRow | undefined,
  expectedVersion: number,
): AttachRefusal | undefined {
  if (proposal === undefined) {
    return NO_LONGER_EXISTS;
  }
  if (proposal.status !== 'proposed') {
    return { kind: 'not_proposed', status: proposal.status };
  }
  if (proposal.rowVersion !== expectedVersion) {
    return changedElsewhere(proposal);
  }
  if (proposal.origin !== 'detection') {
    return { kind: 'not_from_detection' };
  }
  if (proposal.id === entry?.id) {
    return { kind: 'same_type' };
  }
  const refusal = entryRefusal(entry);
  return refusal === undefined ? undefined : { kind: 'invalid_entry', refusal };
}

/** Rejects the proposal `typeId` as a duplicate of an existing type (TAX-13, CL-TAX-16). */
async function rejectAsDuplicate(tx: Transaction, typeId: string): Promise<void> {
  await tx
    .update(eventTypes)
    .set({
      status: 'rejected',
      rejectionReason: 'duplicate_of_existing_type',
      rowVersion: sql`${eventTypes.rowVersion} + 1`,
    })
    .where(eq(eventTypes.id, typeId));
  await recordRejection(tx, typeId);
}

/**
 * Attaches the pending detection proposal `proposalId` as an occurrence of the entry
 * `entryId`, in the caller's transaction `tx` (TAX-18, H-TAX-12, TAX-02, TAX-13): its
 * occurrences, the originating one included, move to that entry as ordinary occurrences,
 * and it is rejected as a duplicate of an existing type, with its dated transition, so
 * that its identifier stays taken; its illustration sources are erased, the entry keeping
 * its own, and the rejection is journaled. The composed action then moves its facts on the
 * detection side. Refused with no write, in this order (CL-IHM-18): when the proposal is
 * gone; when it is no longer proposed; when its version is no longer `expectedVersion`,
 * with the proposal as it now stands; when it does not come from detection; when both are
 * the same type; and when the entry takes no occurrence, whose own version is not judged.
 * Returns the number of occurrences moved.
 */
export async function attachAsOccurrence(
  tx: Transaction,
  proposalId: string,
  { entryId, expectedVersion }: ProposalAttachment,
): Promise<Result<number, AttachRefusal>> {
  // Both rows stay locked, so that the version judged here cannot move before the writes.
  const proposal = await lockedType(tx, proposalId);
  const refusal = attachRefusal(proposal, await lockedType(tx, entryId), expectedVersion);
  if (refusal !== undefined) {
    return err(refusal);
  }
  const moved = await tx
    .update(typeOccurrences)
    .set({ eventTypeId: entryId, isOriginatingFact: false })
    .where(eq(typeOccurrences.eventTypeId, proposalId))
    .returning({ id: typeOccurrences.id });
  await rejectAsDuplicate(tx, proposalId);
  return ok(moved.length);
}
