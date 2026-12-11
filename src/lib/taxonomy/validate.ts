import 'server-only';

import { eq, sql } from 'drizzle-orm';

import { requestDerivation } from '@/lib/calendar-events';
import {
  eventTypes,
  eventTypeStatusChanges,
  typeIllustrationSources,
  typeSheetVersions,
  updateVersioned,
} from '@/lib/db';
import { record } from '@/lib/journal';
import { err, ok } from '@/lib/result';
import { requestRecalculation } from '@/lib/sensitivity';
import { now } from '@/lib/time';
import { sentence } from '@/lib/wording';

import { sheetContent } from './queries';

import type { EventTypeRow } from './types';
import type { NoLongerExists, Transaction } from '@/lib/db';
import type { ChangedElsewhere, Result } from '@/lib/result';

/** An element of the sheet that TAX-01 requires before a validation (TAX-12). */
export type SheetElement =
  | 'name'
  | 'definition'
  | 'inclusionCriteria'
  | 'exclusionCriteria'
  | 'datingRule'
  | 'genericExample'
  | 'documentationDifficulty';

/** The required elements of a sheet as its columns hold them, an empty one being null. */
type CompleteSheetColumns = Readonly<Pick<EventTypeRow, SheetElement>>;

/**
 * A point of the clean-and-datable checklist (TAX-04 to TAX-07, TAX-12): the dating point
 * is `dating_press` for a research type and `dating_schedule` for a calendar-derived one
 * (CL-TAX-20).
 */
export type ChecklistPoint =
  | 'public_fact'
  | 'yes_or_no_criteria'
  | 'single_type'
  | 'player_by_name'
  | 'independent_of_measured_game'
  | 'dating_press'
  | 'dating_schedule'
  | 'difficulty_given'
  | 'no_real_person';

/** The eight points of the checklist of one type, in the order of TAX-12. */
export type ValidationChecklist = readonly ChecklistPoint[];

/** The owner's validation as its screen sends it (TAX-12, CL-IHM-18). */
export type Validation = Readonly<{
  /** The checklist points that the owner confirmed, one by one. */
  confirmed: readonly ChecklistPoint[];
  /** The `row_version` that the screen showed. */
  expectedVersion: number;
}>;

/** Why a validation is refused. */
export type ValidationRefusal =
  | Readonly<{ kind: 'incomplete_sheet'; missing: readonly SheetElement[] }>
  | Readonly<{ kind: 'unconfirmed_points'; unconfirmed: readonly ChecklistPoint[] }>
  | ChangedElsewhere<EventTypeRow>
  | NoLongerExists
  // Only a proposal is validated here: a withdrawn type is reactivated, a rejected one
  // reopened first (TAX-10, TAX-14, TAX-32).
  | Readonly<{ kind: 'not_proposed'; status: EventTypeRow['status'] }>;

/**
 * A validated type as it now stands, and its version 1, by its `id`, which
 * `recordProposedSupplements` takes, and its `versionNumber` (TAX-20, TAX-26).
 */
export type Validated = Readonly<{
  type: EventTypeRow;
  version: Readonly<{ id: number; versionNumber: number }>;
}>;

const NO_LONGER_EXISTS: NoLongerExists = { kind: 'no_longer_exists' };
// The elements of TAX-01 that a validated row keeps filled (event_types_complete_sheet_check).
const SHEET_ELEMENTS: readonly SheetElement[] = [
  'name',
  'definition',
  'inclusionCriteria',
  'exclusionCriteria',
  'datingRule',
  'genericExample',
  'documentationDifficulty',
];
// The elements that detection may store as the mention "text not kept" (CL-DET-18).
const MENTION_ELEMENTS: ReadonlySet<SheetElement> = new Set(['name', 'definition']);
// The checklist before and after its dating point (TAX-12).
const POINTS_BEFORE_DATING: readonly ChecklistPoint[] = [
  'public_fact',
  'yes_or_no_criteria',
  'single_type',
  'player_by_name',
  'independent_of_measured_game',
];
const POINTS_AFTER_DATING: readonly ChecklistPoint[] = ['difficulty_given', 'no_real_person'];
// The version that a validation creates (TAX-20).
const FIRST_VERSION = 1;

/**
 * The elements of TAX-01 that `sheet` leaves empty, in the order of the sheet: none for a
 * complete sheet (TAX-01, TAX-12). The name and the definition also count as missing when
 * they are still the mention "text not kept" (`sentence('notifications.textNotKept')`),
 * which a detection proposal keeps until the owner completes it (CL-DET-18); the comparison
 * is exact, on the stored text, so a name that only contains those words is not missing.
 * Validation, reactivation, merge, split and modification check it before any write, so that
 * the row check of a validated type never answers for them. An empty element is null, as
 * every writer of the sheet stores a blank text (`editProposal`, `sheetColumns`): pass the
 * stored row or `sheetColumns`, never raw input.
 */
export function missingSheetElements(sheet: CompleteSheetColumns): readonly SheetElement[] {
  const textNotKept = sentence('notifications.textNotKept');
  return SHEET_ELEMENTS.filter(
    (element) =>
      sheet[element] === null || (MENTION_ELEMENTS.has(element) && sheet[element] === textNotKept),
  );
}

/**
 * The eight points of the clean-and-datable checklist of `type`, in the order of TAX-12:
 * a public, observable fact, yes-or-no criteria, no fact shared with another validated
 * type, a player targeted by name, no criterion depending on the measured game (TAX-04,
 * TAX-06, TAX-07), a single reference date established by a dated press source or, for a
 * calendar-derived type, by the schedule (TAX-05, CL-TAX-20), the documentation difficulty
 * given and an example naming no real person. Keys only: the screen writes each point
 * with its fixed sentence of `@/lib/wording`.
 */
export function checklistFor(
  type: Readonly<Pick<EventTypeRow, 'calendarDerivation'>>,
): ValidationChecklist {
  const dating: ChecklistPoint =
    type.calendarDerivation === null ? 'dating_press' : 'dating_schedule';
  return [...POINTS_BEFORE_DATING, dating, ...POINTS_AFTER_DATING];
}

/** Why `type`, a proposal, cannot be validated with the points `confirmed`, if it cannot. */
function refusalOf(
  type: EventTypeRow,
  confirmed: readonly ChecklistPoint[],
): ValidationRefusal | undefined {
  const missing = missingSheetElements(type);
  if (missing.length > 0) {
    return { kind: 'incomplete_sheet', missing };
  }
  const unconfirmed = checklistFor(type).filter((point) => !confirmed.includes(point));
  return unconfirmed.length > 0 ? { kind: 'unconfirmed_points', unconfirmed } : undefined;
}

/**
 * Creates version 1 of the validated `type`, with the full content of its sheet (TAX-20,
 * CL-TAX-06).
 */
async function createFirstVersion(
  tx: Transaction,
  type: EventTypeRow,
  at: Date,
): Promise<Validated['version']> {
  const [version] = await tx
    .insert(typeSheetVersions)
    .values({
      eventTypeId: type.id,
      versionNumber: FIRST_VERSION,
      createdAt: at,
      kind: 'validation',
      content: sheetContent(type),
    })
    .returning({ id: typeSheetVersions.id, versionNumber: typeSheetVersions.versionNumber });
  if (version === undefined) {
    throw new Error(`The insert of the first version of ${type.id} returned no row.`);
  }
  return version;
}

/**
 * Requests the full derivation of a calendar-derived `type` for every eligible player
 * (CL-TAX-19, CL-TAX-20); a research type needs none.
 */
async function deriveIfCalendarDerived(tx: Transaction, type: EventTypeRow): Promise<void> {
  if (type.calendarDerivation === null) {
    return;
  }
  const requested = await requestDerivation(tx, {
    kind: 'full',
    cause: 'type_validated',
    eventType: type.id,
  });
  if (!requested.ok) {
    throw new Error(`The calendar-derived type ${type.id} was refused a derivation.`);
  }
}

/**
 * The effects of the validation of `type`: its dated transition, version 1, its
 * illustration sources erased, the journal entry, the derivation of a calendar-derived
 * type and a full recalculation (TAX-10, TAX-20, CL-TAX-16, CL-TAX-19, CL-SEN-17).
 */
async function applyValidation(tx: Transaction, type: EventTypeRow): Promise<Validated> {
  const at = new Date(now());
  await tx.insert(eventTypeStatusChanges).values({
    eventTypeId: type.id,
    changedAt: at,
    fromStatus: 'proposed',
    toStatus: 'validated',
  });
  const version = await createFirstVersion(tx, type, at);
  await tx.delete(typeIllustrationSources).where(eq(typeIllustrationSources.eventTypeId, type.id));
  await record(tx, { messageKey: 'type_validated', eventTypeId: type.id });
  await deriveIfCalendarDerived(tx, type);
  await requestRecalculation(tx, { kind: 'full' }, 'taxonomy_changed');
  return { type, version };
}

/**
 * Validates the proposed type `typeId` in the caller's transaction `tx`, only if its
 * version is still `validation.expectedVersion`: the explicit act of the owner, the one
 * way a type becomes validated (TAX-12, TAX-20, D-12, CL-IHM-18, CL-DET-18). Refused with
 * no write, in this order: when the type is gone; when it is not proposed; when its version
 * moved on, with the type as it now stands, so that the screen never reads a reason drawn
 * from a sheet it did not show (the versioned save gives this refusal, for a version that
 * moved before the read as for one that moves before the write); when its sheet misses an
 * element of TAX-01, naming each one, a name or a definition that is still the mention "text
 * not kept" being missing (`missingSheetElements`, CL-DET-18); and when a point of its
 * checklist (`checklistFor`) is not among those the owner confirmed, naming each one. A
 * validation moves the type to validated with a dated transition, creates version 1 of kind
 * `validation` with the full content of the sheet (the edits of the proposal made none, CL-TAX-06),
 * erases its illustration sources (CL-TAX-16), journals the owner's act, requests a full
 * derivation, cause `type_validated`, for every eligible player of a calendar-derived type
 * (CL-TAX-19, CL-TAX-20), and a full recalculation, cause `taxonomy_changed` (CL-SEN-17).
 * The supplementary requests that a research type calls for are the screen's, through
 * `recordProposedSupplements` (TAX-20, CL-BKT-25).
 */
export async function validate(
  tx: Transaction,
  typeId: string,
  validation: Validation,
): Promise<Result<Validated, ValidationRefusal>> {
  const [before] = await tx.select().from(eventTypes).where(eq(eventTypes.id, typeId));
  if (before === undefined) {
    return err(NO_LONGER_EXISTS);
  }
  if (before.status !== 'proposed') {
    return err({ kind: 'not_proposed', status: before.status });
  }
  // A stale version is left to the save, which refuses it with the type as it now stands,
  // so that the screen never reads a reason drawn from a sheet it did not show (CL-IHM-18).
  const refusal =
    before.rowVersion === validation.expectedVersion
      ? refusalOf(before, validation.confirmed)
      : undefined;
  if (refusal !== undefined) {
    return err(refusal);
  }
  const saved = await updateVersioned(tx, eventTypes, {
    where: eq(eventTypes.id, typeId),
    expectedVersion: validation.expectedVersion,
    set: { status: 'validated', currentVersionNumber: FIRST_VERSION },
  });
  return saved.ok ? ok(await applyValidation(tx, saved.value)) : err(saved.error);
}

/**
 * Adds `count` to the number of supplementary requests that the version `versionId`
 * proposed, in the caller's transaction `tx`, the one of the validation, reactivation,
 * substantive change, merge or split that created it, as its screen counts them with
 * `backtests.proposedSupplements` (TAX-20, TAX-26, CL-BKT-25, module map section 1.7). The
 * count never decreases: a negative or fractional `count`, or an unknown version, is a bug.
 */
export async function recordProposedSupplements(
  tx: Transaction,
  versionId: number,
  count: number,
): Promise<void> {
  if (!Number.isSafeInteger(count) || count < 0) {
    throw new Error(`A version cannot propose ${String(count)} more supplementary requests.`);
  }
  const updated = await tx
    .update(typeSheetVersions)
    .set({
      supplementaryRequestsProposedCount: sql`${typeSheetVersions.supplementaryRequestsProposedCount} + ${count}`,
    })
    .where(eq(typeSheetVersions.id, versionId))
    .returning({ id: typeSheetVersions.id });
  if (updated.length === 0) {
    throw new Error(`No version ${String(versionId)} to record proposed supplements on.`);
  }
}
