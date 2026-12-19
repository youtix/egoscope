import 'server-only';

import { eq } from 'drizzle-orm';

import { eventTypes, typeSheetChanges, updateVersioned } from '@/lib/db';
import { record } from '@/lib/journal';
import { getParam, noteCalculationChange } from '@/lib/params';
import { err, ok } from '@/lib/result';
import { requestRecalculation } from '@/lib/sensitivity';
import { now } from '@/lib/time';

import { sheetContent } from './queries';

import type { SwitchedOffCriterion } from './proposals';
import type { SheetChangeContent } from './type-detail';
import type { EventTypeRow } from './types';
import type { NoLongerExists, Transaction } from '@/lib/db';
import type { ChangedElsewhere, Result } from '@/lib/result';

/**
 * A change of the criterion switched off, with the `row_version` that the screen showed
 * (CL-IHM-18).
 */
export type CriterionSwitch = Readonly<{
  /** The criterion to switch off, or null for none (ADR 0016, CL-TAX-17). */
  criterion: SwitchedOffCriterion | null;
  expectedVersion: number;
}>;

/** Why a change of the criterion switched off is refused. */
export type CriterionSwitchRefusal =
  | ChangedElsewhere<EventTypeRow>
  | NoLongerExists
  // A proposal holds its criterion in its sheet (CL-TAX-17); a rejected or withdrawn type is not changed.
  | Readonly<{ kind: 'not_validated'; status: EventTypeRow['status'] }>
  // Co-occurring cases, while their parameter is off and the type does not hold them already.
  | Readonly<{ kind: 'not_offered' }>;

/** The type as it now stands, and whether the change altered it: the same value changes nothing. */
export type CriterionSwitched = Readonly<{ type: EventTypeRow; changed: boolean }>;

const NO_LONGER_EXISTS: NoLongerExists = { kind: 'no_longer_exists' };
const NOT_OFFERED = { kind: 'not_offered' } as const;
// A full recalculation, which the cause of a change of parameter gives (SEN-37, CL-SEN-17).
const FULL = { kind: 'full' } as const;

/** A history entry's content: the sheet's, with the switched-off criterion (TAX-21, CL-TAX-17). */
const changeContent = (type: EventTypeRow): SheetChangeContent => ({
  ...sheetContent(type),
  switchedOffCriterion: type.switchedOffCriterion,
});

/**
 * The effects of a saved change of the switch, all in `tx` (CL-TAX-17): the history entry
 * with the content before and after, no version and no reason, the journal entry, the
 * move of the date of the last change that affects calculations (CL-TRV-17, IHM-51) and
 * the full recalculation with the cause `parameter_change` (SEN-37).
 */
async function applyChange(tx: Transaction, before: EventTypeRow, after: EventTypeRow) {
  await tx.insert(typeSheetChanges).values({
    eventTypeId: after.id,
    changedAt: new Date(now()),
    changeKind: 'criterion_switch',
    substantiveScope: null,
    reason: null,
    contentBefore: changeContent(before),
    contentAfter: changeContent(after),
    resultingVersionNumber: null,
  });
  const journalEntryId = await record(tx, {
    messageKey: 'criterion_switch_changed',
    eventTypeId: after.id,
  });
  await noteCalculationChange(tx, {
    oldValue: before.switchedOffCriterion,
    newValue: after.switchedOffCriterion,
    journalEntryId,
  });
  await requestRecalculation(tx, FULL, 'parameter_change');
}

/**
 * Switches off at most one doubtful-case criterion of the validated type `typeId`, or none,
 * in the caller's transaction `tx`, only if its version is still `change.expectedVersion`
 * (ADR 0016, CL-TAX-17, CL-IHM-18). The criterion is playing time too low (SEN-12), return
 * from injury (SEN-13), unusual stakes (SEN-14), opponent strength (SEN-15) or co-occurring
 * cases (SEN-06), offered only while `sensitivity.coOccurringCasesDoubtful` is on, unless the
 * type holds it already (the rule of a proposal). A change writes a `criterion_switch`
 * history entry with the content before and after, creates no version, writes a journal
 * entry, moves the date of the last change that affects calculations (CL-TRV-17, IHM-51) and
 * records a full recalculation with the cause `parameter_change` (SEN-37). Refused, in this
 * order, when the type is gone, when it is not validated, and when its version moved on, with
 * the type as it now stands: a stale save skips the two judgments below, the value that the
 * type holds and the offer of co-occurring cases, so that the owner never decides on a sheet
 * they no longer see (CL-IHM-18). At the version shown, the value that the type holds changes
 * nothing and writes nothing, and co-occurring cases are refused while they are not offered.
 */
export async function setSwitchedOffCriterion(
  tx: Transaction,
  typeId: string,
  change: CriterionSwitch,
): Promise<Result<CriterionSwitched, CriterionSwitchRefusal>> {
  const [before] = await tx.select().from(eventTypes).where(eq(eventTypes.id, typeId));
  if (before === undefined) {
    return err(NO_LONGER_EXISTS);
  }
  if (before.status !== 'validated') {
    return err({ kind: 'not_validated', status: before.status });
  }
  // A stale version is left to the save, which refuses it with the type as it now stands.
  const isShown = before.rowVersion === change.expectedVersion;
  if (isShown && before.switchedOffCriterion === change.criterion) {
    return ok({ type: before, changed: false });
  }
  // The same-value return above lets a type that holds co-occurring cases keep them.
  if (
    isShown &&
    change.criterion === 'co_occurring' &&
    !(await getParam(tx, 'sensitivity.coOccurringCasesDoubtful'))
  ) {
    return err(NOT_OFFERED);
  }
  const saved = await updateVersioned(tx, eventTypes, {
    where: eq(eventTypes.id, typeId),
    expectedVersion: change.expectedVersion,
    set: { switchedOffCriterion: change.criterion },
  });
  if (!saved.ok) {
    return err(saved.error);
  }
  await applyChange(tx, before, saved.value);
  return ok({ type: saved.value, changed: true });
}
