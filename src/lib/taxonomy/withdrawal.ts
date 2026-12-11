import 'server-only';

import { desc, eq } from 'drizzle-orm';

import { requestDerivation } from '@/lib/calendar-events';
import { typeSheetVersions } from '@/lib/db';
import { record } from '@/lib/journal';
import { err, ok } from '@/lib/result';
import { requestRecalculation } from '@/lib/sensitivity';

import {
  breachesOf,
  NO_LONGER_EXISTS,
  readType,
  recordTransition,
  saveVersioned,
  trimmed,
} from './lifecycle';
import { checklistFor } from './validate';

import type { EventTypeRow } from './types';
import type { Validated, Validation } from './validate';
import type { TextRuleBreach } from '@/lib/ai-exchange';
import type { NoLongerExists, Transaction } from '@/lib/db';
import type { ChangedElsewhere, Result } from '@/lib/result';

/** The owner's withdrawal of a validated type as its screen sends it (TAX-31, CL-IHM-18). */
export type Withdrawal = Readonly<{
  /** The reason that the owner typed (CL-TAX-11). */
  reason: string;
  /** The `row_version` that the screen showed. */
  expectedVersion: number;
}>;

/** What is wrong with the text of a withdrawal: not typed, or against the wording rules. */
export type ReasonProblem = 'required' | readonly TextRuleBreach[];
/** Why a withdrawal is refused (TAX-10, TAX-31, CL-IHM-18). */
export type WithdrawalRefusal =
  | NoLongerExists
  | Readonly<{ kind: 'not_validated'; status: EventTypeRow['status'] }>
  | ChangedElsewhere<EventTypeRow>
  | Readonly<{ kind: 'invalid_reason'; problem: ReasonProblem }>;

/** Why a reactivation is refused (TAX-10, TAX-32, CL-IHM-18). */
export type ReactivationRefusal =
  | NoLongerExists
  | Readonly<{ kind: 'not_withdrawn'; status: EventTypeRow['status'] }>
  // A type that a merge absorbed or a split replaced is never reactivated (domain model, event types 2.1).
  | Readonly<{ kind: 'absorbed_by_merge' }>
  | Readonly<{ kind: 'withdrawn_by_split' }>
  | ChangedElsewhere<EventTypeRow>
  | Readonly<{ kind: 'unconfirmed_points'; unconfirmed: Validation['confirmed'] }>;

/** What is wrong with the withdrawal `reason`, trimmed: nothing typed, or the wording rules (CL-TAX-11, DSN-10). */
async function reasonProblem(
  tx: Transaction,
  reason: string | null,
): Promise<ReasonProblem | undefined> {
  if (reason === null) {
    return 'required';
  }
  const breaches = await breachesOf(tx, reason);
  return breaches.length > 0 ? breaches : undefined;
}

/** Why the validated `type` is not withdrawn with `withdrawal`, if it is not (TAX-31, CL-IHM-18). */
async function withdrawalRefusal(
  tx: Transaction,
  type: EventTypeRow,
  withdrawal: Withdrawal,
): Promise<WithdrawalRefusal | undefined> {
  if (type.status !== 'validated') {
    return { kind: 'not_validated', status: type.status };
  }
  // A stale version is left to the save, so that no reason is drawn from a sheet the screen did not show.
  if (type.rowVersion !== withdrawal.expectedVersion) {
    return undefined;
  }
  const problem = await reasonProblem(tx, trimmed(withdrawal.reason));
  return problem === undefined ? undefined : { kind: 'invalid_reason', problem };
}

/**
 * Withdraws the validated type `typeId` in the caller's transaction `tx`, only if its
 * version is still `withdrawal.expectedVersion` (TAX-10, TAX-31, CL-TAX-11, CL-TAX-20,
 * CL-IHM-18). Refused with no write, in this order: when the type is gone; when it is not
 * validated; when its version moved on, with the type as it now stands; and when the
 * reason, trimmed, is empty or breaks the wording rules under `events.maxDescriptionLength`
 * (DSN-10). A withdrawal moves the type to withdrawn with the reason the owner typed
 * (kind `entered`), a dated transition and a journal entry, and requests a full
 * recalculation, cause `taxonomy_changed` (CL-SEN-17). It erases no event and no case,
 * and requests no derivation: the derivation itself leaves a withdrawn calendar-derived
 * type without new events (CL-TAX-20).
 */
export async function withdrawType(
  tx: Transaction,
  typeId: string,
  withdrawal: Withdrawal,
): Promise<Result<EventTypeRow, WithdrawalRefusal>> {
  const before = await readType(tx, typeId);
  if (before === undefined) {
    return err(NO_LONGER_EXISTS);
  }
  const refusal = await withdrawalRefusal(tx, before, withdrawal);
  if (refusal !== undefined) {
    return err(refusal);
  }
  const saved = await saveVersioned(tx, {
    typeId,
    expectedVersion: withdrawal.expectedVersion,
    set: {
      status: 'withdrawn',
      withdrawalReasonKind: 'entered',
      withdrawalReason: trimmed(withdrawal.reason),
    },
  });
  if (saved.ok) {
    await recordTransition(tx, typeId, { fromStatus: 'validated', toStatus: 'withdrawn' });
    await record(tx, { messageKey: 'type_withdrawn', eventTypeId: typeId });
    await requestRecalculation(tx, { kind: 'full' }, 'taxonomy_changed');
  }
  return saved;
}

/** Why the withdrawn `type` is not reactivated with `validation`, if it is not (TAX-32, CL-IHM-18). */
function reactivationRefusal(
  type: EventTypeRow,
  validation: Validation,
): ReactivationRefusal | undefined {
  if (type.status !== 'withdrawn') {
    return { kind: 'not_withdrawn', status: type.status };
  }
  // Which no fresher version changes, so that it is judged before the version.
  if (type.withdrawalReasonKind === 'merged_into') {
    return { kind: 'absorbed_by_merge' };
  }
  if (type.withdrawalReasonKind === 'split_into') {
    return { kind: 'withdrawn_by_split' };
  }
  // A stale version is left to the save, so that no point is judged on a sheet the screen did not show.
  const unconfirmed =
    type.rowVersion === validation.expectedVersion
      ? checklistFor(type).filter((point) => !validation.confirmed.includes(point))
      : [];
  return unconfirmed.length > 0 ? { kind: 'unconfirmed_points', unconfirmed } : undefined;
}

/**
 * The version that `type`, validated again, keeps in force: its latest, which a
 * reactivation does not create (CL-TAX-11).
 */
async function versionInForce(tx: Transaction, type: EventTypeRow): Promise<Validated['version']> {
  const [version] = await tx
    .select({ id: typeSheetVersions.id, versionNumber: typeSheetVersions.versionNumber })
    .from(typeSheetVersions)
    .where(eq(typeSheetVersions.eventTypeId, type.id))
    .orderBy(desc(typeSheetVersions.versionNumber))
    .limit(1);
  if (version === undefined) {
    throw new Error(`The reactivated type ${type.id} has no version.`);
  }
  return version;
}

/**
 * Requests the full derivation of the reactivated calendar-derived `type` for every
 * eligible player, which creates the events missed meanwhile (CL-TAX-19, CL-TAX-20); a
 * research type needs none.
 */
async function deriveIfCalendarDerived(tx: Transaction, type: EventTypeRow): Promise<void> {
  if (type.calendarDerivation === null) {
    return;
  }
  const requested = await requestDerivation(tx, {
    kind: 'full',
    cause: 'type_reactivated',
    eventType: type.id,
  });
  if (!requested.ok) {
    throw new Error(`The calendar-derived type ${type.id} was refused a derivation.`);
  }
}

/**
 * The effects of the reactivation of `type`: its dated transition, the journal entry, the
 * derivation of a calendar-derived type, a full recalculation and the version in force
 * (TAX-10, TAX-32, CL-TAX-19, CL-TAX-20, CL-SEN-17).
 */
async function applyReactivation(tx: Transaction, type: EventTypeRow): Promise<Validated> {
  await recordTransition(tx, type.id, { fromStatus: 'withdrawn', toStatus: 'validated' });
  await record(tx, { messageKey: 'type_reactivated', eventTypeId: type.id });
  await deriveIfCalendarDerived(tx, type);
  await requestRecalculation(tx, { kind: 'full' }, 'taxonomy_changed');
  return { type, version: await versionInForce(tx, type) };
}

/**
 * Reactivates the withdrawn type `typeId` in the caller's transaction `tx`, only if its
 * version is still `validation.expectedVersion`: the checklist of TAX-12 confirmed again
 * on its current content (TAX-10, TAX-32, CL-TAX-11, CL-TAX-20, CL-IHM-18). Refused with
 * no write, in this order: when the type is gone; when it is not withdrawn; when a merge
 * absorbed it or a split replaced it (`absorbed_by_merge`, `withdrawn_by_split`), which no
 * fresher version changes; when its version moved on, with the type as it now stands; and
 * when a point of its checklist (`checklistFor`) is not among those the owner confirmed,
 * naming each one. A reactivation moves the type back to validated with its withdrawal
 * cleared, a dated transition and a journal entry, creates no version, and requests a
 * full recalculation, cause `taxonomy_changed`, and, for a calendar-derived type, a full
 * derivation, cause `type_reactivated`, for every eligible player (CL-TAX-19). It gives
 * back the version in force, for the screen to record the supplements it proposes
 * (`recordProposedSupplements`).
 */
export async function reactivate(
  tx: Transaction,
  typeId: string,
  validation: Validation,
): Promise<Result<Validated, ReactivationRefusal>> {
  const before = await readType(tx, typeId);
  if (before === undefined) {
    return err(NO_LONGER_EXISTS);
  }
  const refusal = reactivationRefusal(before, validation);
  if (refusal !== undefined) {
    return err(refusal);
  }
  const saved = await saveVersioned(tx, {
    typeId,
    expectedVersion: validation.expectedVersion,
    set: { status: 'validated', withdrawalReasonKind: null, withdrawalReason: null },
  });
  return saved.ok ? ok(await applyReactivation(tx, saved.value)) : err(saved.error);
}
