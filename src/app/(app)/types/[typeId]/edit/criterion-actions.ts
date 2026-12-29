'use server';

import { refresh } from 'next/cache';

import { transaction } from '@/lib/db';
import { requestRun } from '@/lib/scheduler';
import { parseSwitchedOffCriterion, sheetFieldNames } from '@/lib/screen-parts';
import { registry } from '@/lib/tasks';
import { setSwitchedOffCriterion } from '@/lib/taxonomy';
import { sentence } from '@/lib/wording';

import {
  refusedState,
  requireOwner,
  saveTarget,
  sheetParseErrors,
  unknownTarget,
  withDatabase,
} from './save-answers';

import type { CriterionState } from './criterion-form';
import type { SaveTarget } from './save-answers';
import type { Database } from '@/lib/db';
import type { CriterionSwitch } from '@/lib/taxonomy';

/** What a criterion that is not offered shows: its error beside the field and in the summary. */
function notOfferedState(target: SaveTarget): CriterionState {
  const field = sheetFieldNames('').switchedOffCriterion;
  return {
    ...target.carried,
    errors: { [field]: sentence('taxonomy.sheetCriterionNotOffered') },
  };
}

/**
 * The change of `target` to `criterion`, in one transaction. Once a real change is
 * committed, and only then, it asks for a run of the recalculation, whose answer the form
 * does not read, and renders the screen again (ADR 0016, CL-TAX-17, SEN-37).
 */
async function switchStep(
  db: Database,
  target: SaveTarget,
  criterion: CriterionSwitch['criterion'],
): Promise<CriterionState> {
  const saved = await transaction(async (tx) =>
    setSwitchedOffCriterion(tx, target.typeId, {
      criterion,
      expectedVersion: target.carried.version,
    }),
  );
  if (!saved.ok) {
    return saved.error.kind === 'not_offered'
      ? notOfferedState(target)
      : refusedState(saved.error, target.carried);
  }
  const { type, changed } = saved.value;
  if (changed) {
    await requestRun(db, registry(), 'recalculation');
    refresh();
  }
  return { version: type.rowVersion, outcome: changed ? 'saved' : 'in_force' };
}

/**
 * Switches off the doubtful-case criterion of the validated type `typeId` that its form
 * sent, or none, if the type is still at the version that the form's state holds
 * (CL-TAX-17, ADR 0016, CL-IHM-18). The session is checked first (TRV-58); a value that no
 * form sends is refused before anything is read. The value in force changes nothing;
 * refused, the form shows why in the operation's order and keeps the owner's choice.
 */
export async function switchCriterion(
  typeId: unknown,
  previous: CriterionState,
  formData: FormData,
): Promise<CriterionState> {
  await requireOwner(typeId);
  const target = saveTarget(typeId, previous);
  if (target === null) {
    return unknownTarget();
  }
  const criterion = parseSwitchedOffCriterion(formData, '');
  return criterion.ok
    ? withDatabase(target, async (db) => switchStep(db, target, criterion.value))
    : { ...target.carried, errors: sheetParseErrors(criterion.error) };
}
