'use server';

import { redirect } from 'next/navigation';

import { requireSession } from '@/lib/auth';
import { inheritCoverage, proposedSupplements } from '@/lib/backtests';
import { getDb, transaction } from '@/lib/db';
import { paths } from '@/lib/navigation';
import { err, ok } from '@/lib/result';
import { requestRun } from '@/lib/scheduler';
import { registry } from '@/lib/tasks';
import { recordProposedSupplements, split } from '@/lib/taxonomy';

import { parseSplit, parseTarget } from './schema';
import { locatedRefusal, refusedState } from './split-refusals';

import type { SplitTarget } from './schema';
import type { ShownRefusal, SplitDone, SplitState, Unavailable } from './split-refusals';
import type { DatabaseError, Transaction } from '@/lib/db';
import type { Result } from '@/lib/result';
import type { Split, SplitMade, SplitRefusal } from '@/lib/taxonomy';
import type { Route } from 'next';

const NO_LONGER_EXISTS: ShownRefusal = { kind: 'no_longer_exists' };
const UNAVAILABLE: Unavailable = { kind: 'unavailable' };

/**
 * What the new types carry over once `split` has made them, in its transaction (module map
 * §1.7 "Split a type"): each inherits the original's periods that still count, under
 * version 0 (CL-BKT-06), then its version 1 records the supplements proposed for it, every
 * `type` proposal whatever its offer, read after the inheritance (TAX-26, BKT-05).
 */
async function carryOver(tx: Transaction, made: SplitMade): Promise<void> {
  await inheritCoverage(tx, {
    kind: 'split',
    originalTypeId: made.original.id,
    resultingTypeIds: made.types.map(({ type }) => type.id),
  });
  for (const { type, version } of made.types) {
    const proposals = await proposedSupplements(tx, { eventTypeId: type.id });
    await recordProposedSupplements(tx, version.id, proposals.length);
  }
}

/**
 * Splits `typeId` as `request` says and carries the coverage and the supplements over to
 * the new types, in one transaction: all of it is committed, or nothing when `split`
 * refuses or a later step fails (TAX-29, module map §1.7).
 */
async function splitAndCarryOver(
  typeId: string,
  request: Split,
): Promise<Result<SplitMade, DatabaseError | SplitRefusal>> {
  return transaction(async (tx) => {
    const made = await split(tx, typeId, request);
    if (made.ok) {
      await carryOver(tx, made.value);
    }
    return made;
  });
}

/**
 * The target that the screen bound, once the session is checked (TRV-58): a target that
 * no screen binds names no type; a device without a session goes to log in, or to choose
 * its password; a session that cannot be checked refuses the split for now.
 */
async function checkedTarget(target: SplitTarget): Promise<Result<SplitTarget, SplitState>> {
  const parsed = parseTarget(target);
  if (parsed === null) {
    return err(refusedState(NO_LONGER_EXISTS));
  }
  const session = await requireSession(paths.splitType(parsed.typeId));
  if (session.ok) {
    return ok(parsed);
  }
  return 'redirect' in session.error
    ? // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- auth writes the target, a login or choose-password address, as a string, as screen-guard.ts reads it, so typed routes cannot check it
      redirect(session.error.redirect as Route)
    : err(refusedState(UNAVAILABLE));
}

/** The split made, as the result shows it in place of the form (TAX-29). */
function doneState(made: SplitMade): SplitDone {
  return {
    status: 'split',
    original: { id: made.original.id, name: made.original.name },
    types: made.types.map(({ type }) => ({
      id: type.id,
      name: type.name,
      href: paths.typeSheet(type.id),
    })),
    toDistribute: {
      count: made.markedToDistribute,
      href: paths.eventsToReview(made.original.id),
    },
  };
}

/**
 * Splits a validated research type into the types of two or more sheets, all validated in
 * the same act, each after its checklist (TAX-29, TAX-12, CL-TAX-20): for an open session
 * only (TRV-58), if the type is still at the version that the screen showed (CL-IHM-18).
 * The split, the coverage that the new types inherit (CL-BKT-06) and the supplements that
 * each version 1 records (TAX-26) are one transaction; once it is committed, the full
 * recalculation that the split recorded starts in the same request, whatever the run
 * request answers (CL-SEN-16), and the form shows the new types and the events to
 * distribute. A refusal saves nothing and starts nothing: the form keeps every sheet with
 * what to put right, or shows the type as it now stands.
 */
export async function splitTypeAction(
  target: SplitTarget,
  _previous: SplitState,
  formData: FormData,
): Promise<SplitState> {
  const checked = await checkedTarget(target);
  if (!checked.ok) {
    return checked.error;
  }
  const { typeId, expectedVersion } = checked.value;
  const database = await getDb();
  if (!database.ok) {
    return refusedState(database.error);
  }
  const sent = parseSplit(formData, expectedVersion);
  if (!sent.ok) {
    return refusedState(sent.error);
  }
  const made = await splitAndCarryOver(typeId, sent.value.split);
  if (!made.ok) {
    return refusedState(locatedRefusal(made.error, sent.value.prefixes));
  }
  await requestRun(database.db, registry(), 'recalculation');
  return doneState(made.value);
}
