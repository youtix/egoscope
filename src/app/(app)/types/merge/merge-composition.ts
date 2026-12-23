import 'server-only';

import { inheritCoverage, proposedSupplements } from '@/lib/backtests';
import { ok } from '@/lib/result';
import { eventsToReview, merge, recordProposedSupplements } from '@/lib/taxonomy';

import type { Transaction } from '@/lib/db';
import type { Result } from '@/lib/result';
import type { Merged, MergeRefusal, TypeMerge } from '@/lib/taxonomy';

/**
 * A merge with what follows from it: how many supplements its version records, and how many
 * events of the surviving type are to review, `null` when the merged sheet covers the union.
 */
export type ComposedMerge = Readonly<{
  merged: Merged;
  supplementCount: number;
  eventsToReview: number | null;
}>;

/**
 * Merges types as `request` says, in the caller's transaction `tx`, with what the merge hands
 * over (module map section 1.7, "Merge types"; TAX-27): `merge`, whose refusal ends it with
 * nothing written; the coverage that the surviving type inherits (CL-BKT-06); then the
 * supplements proposed for it, counted once the coverage is inherited, every one whatever its
 * offer, on the merge version (TAX-26). When the merged sheet does not cover the union, it
 * counts the surviving type's events to review, each marked to requalify (TAX-25, CL-TAX-08).
 */
export async function mergeWithCoverage(
  tx: Transaction,
  request: TypeMerge,
): Promise<Result<ComposedMerge, MergeRefusal>> {
  const result = await merge(tx, request);
  if (!result.ok) {
    return result;
  }
  const merged = result.value;
  const survivorTypeId = merged.survivor.id;
  await inheritCoverage(tx, {
    kind: 'merge',
    survivorTypeId,
    absorbedTypeIds: merged.absorbedTypeIds,
    survivorVersionBeforeMerge: merged.survivorVersionBeforeMerge,
  });
  const proposals = await proposedSupplements(tx, { eventTypeId: survivorTypeId });
  await recordProposedSupplements(tx, merged.version.id, proposals.length);
  const toReview = request.coverage.coversUnion ? null : await eventsToReview(tx, survivorTypeId);
  return ok({
    merged,
    supplementCount: proposals.length,
    eventsToReview: toReview === null ? null : toReview.length,
  });
}
