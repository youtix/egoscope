// The composition of a validation, which the action of the validation screen runs in one
// transaction (module map section 1.7).
import 'server-only';

import { eq } from 'drizzle-orm';

import { proposedSupplements } from '@/lib/backtests';
import { eventTypes } from '@/lib/db';
import { requeueProposalArticles } from '@/lib/detection';
import { isLotActive } from '@/lib/navigation';
import { ok } from '@/lib/result';
import { parseConfirmedPoints } from '@/lib/screen-parts';
import { checklistFor, recordProposedSupplements, validate } from '@/lib/taxonomy';

import { CHECKLIST_PREFIX } from './schema';

import type { ValidationTarget } from './schema';
import type { ArticleStatusRefusal } from '@/lib/collection';
import type { Transaction } from '@/lib/db';
import type { Result } from '@/lib/result';
import type { EventTypeRow, ValidationRefusal } from '@/lib/taxonomy';

/** The calendar derivation of the stored type `typeId`, which decides its dating point (CL-TAX-20). */
async function storedDerivation(
  tx: Transaction,
  typeId: string,
): Promise<Pick<EventTypeRow, 'calendarDerivation'>> {
  const [stored] = await tx
    .select({ calendarDerivation: eventTypes.calendarDerivation })
    .from(eventTypes)
    .where(eq(eventTypes.id, typeId));
  return stored ?? { calendarDerivation: null };
}

/**
 * The composition of a validation (module map section 1.7, TAX-19, TAX-20, CL-BKT-25): the
 * type validated with the points of its stored checklist that the form confirmed, then the
 * supplementary requests proposed for it counted on its version 1, then, from Lot 2, the
 * articles linked to it put back in the classification queue (DET-36), whatever the origin
 * of the proposal, since detection links an article to any pending proposal that it matches.
 * All of it is written in the transaction `tx`, which the caller rolls back on a refusal, so
 * that the validation, its count and the requeue are committed together or not at all.
 */
export async function validated(
  tx: Transaction,
  { typeId, expectedVersion }: ValidationTarget,
  formData: FormData,
): Promise<Result<EventTypeRow, ValidationRefusal | ArticleStatusRefusal>> {
  const points = checklistFor(await storedDerivation(tx, typeId));
  const confirmed = parseConfirmedPoints(formData, points, CHECKLIST_PREFIX);
  const validation = await validate(tx, typeId, { confirmed, expectedVersion });
  if (!validation.ok) {
    return validation;
  }
  const proposals = await proposedSupplements(tx, { eventTypeId: typeId });
  await recordProposedSupplements(tx, validation.value.version.id, proposals.length);
  if (isLotActive(2)) {
    const requeued = await requeueProposalArticles(tx, typeId);
    if (!requeued.ok) {
      return requeued;
    }
  }
  return ok(validation.value.type);
}
