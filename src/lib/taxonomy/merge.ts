import 'server-only';

import { asc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';

import {
  events,
  eventTypes,
  eventTypeStatusChanges,
  typeSheetChanges,
  typeSheetVersions,
  updateVersioned,
} from '@/lib/db';
import {
  markTypeLink,
  reassignType,
  reassignTypeKeepingSheet,
  restampSheetVersion,
} from '@/lib/events';
import { record } from '@/lib/journal';
import { changedElsewhere, err, ok } from '@/lib/result';
import { requestRecalculation } from '@/lib/sensitivity';
import { now } from '@/lib/time';

import { changeContent } from './modify';
import { fieldErrors, sheetColumns } from './proposals';
import { SHEET_CONTENT, sheetContent } from './queries';
import { checklistFor, missingSheetElements } from './validate';

import type { ModifiedSheet } from './modify';
import type { InvalidProposalFields } from './proposals';
import type { EventTypeRow } from './types';
import type { ChecklistPoint, ValidationRefusal } from './validate';
import type { NoLongerExists, Transaction } from '@/lib/db';
import type { ChangedElsewhere, Result } from '@/lib/result';

/** A type of a merge, with the `row_version` that the screen showed (CL-IHM-18). */
export type MergedType = Readonly<{ typeId: string; expectedVersion: number }>;

/** The owner's two answers on the merged sheet, independent of each other (TAX-24, TAX-27, CL-TAX-08). */
export type MergeCoverage = Readonly<{
  /** The merged sheet covers at least the union of the merged sheets. */
  coversUnion: boolean;
  /** The merged sheet includes facts that none of the merged sheets included. */
  coversMore: boolean;
}>;

/** A merge as its screen sends it (TAX-27). */
export type TypeMerge = Readonly<{
  survivor: MergedType;
  /** The types that the survivor absorbs: one at least. */
  absorbed: readonly MergedType[];
  /** The merged sheet, whole: what it leaves out is emptied. */
  sheet: ModifiedSheet;
  /** The checklist points of the merged sheet that the owner confirmed, one by one (TAX-12). */
  confirmed: readonly ChecklistPoint[];
  coverage: MergeCoverage;
}>;

/** Why a merge is refused; a refusal that concerns one type names it. */
export type MergeRefusal =
  | Readonly<{ kind: 'no_absorbed_type' }>
  | Readonly<{ kind: 'survivor_absorbed' }>
  | Readonly<{ kind: 'type_given_twice'; typeId: string }>
  | (NoLongerExists & Readonly<{ typeId: string }>)
  // An absorbed type is withdrawn: it merges no more.
  | Readonly<{ kind: 'not_validated'; typeId: string; status: EventTypeRow['status'] }>
  | Readonly<{ kind: 'calendar_derived'; typeId: string }>
  | ChangedElsewhere<EventTypeRow>
  | InvalidProposalFields
  | Extract<ValidationRefusal, Readonly<{ kind: 'incomplete_sheet' | 'unconfirmed_points' }>>;

/**
 * A saved merge: the survivor as it now stands; the merge version, by its `id`, which
 * `recordProposedSupplements` takes, and its `versionNumber`; the version that was the
 * survivor's before, which `backtests.inheritCoverage` takes; the absorbed identifiers; how
 * many events moved to the survivor, and how many this merge marked to requalify (TAX-26,
 * TAX-27). A mark that an earlier narrowing set stays and is not counted, so the events of
 * the survivor left to requalify may be more.
 */
export type Merged = Readonly<{
  survivor: EventTypeRow;
  version: Readonly<{ id: number; versionNumber: number }>;
  survivorVersionBeforeMerge: number;
  absorbedTypeIds: readonly string[];
  movedEvents: number;
  markedToRequalify: number;
}>;

/** A locked type of the merge, with the version that the screen showed. */
type Party = Readonly<{ row: EventTypeRow; expectedVersion: number }>;

/** The survivor and the absorbed types once every check has passed. */
type Parties = Readonly<{ survivor: EventTypeRow; absorbed: readonly EventTypeRow[] }>;

// The version number of a validated type, which its row check keeps set (TAX-20).
const VERSION_NUMBER = z.number().int().min(1);

/** What is wrong with the choice of types of `merge`, if anything (TAX-27). */
function selectionRefusal({ survivor, absorbed }: TypeMerge): MergeRefusal | undefined {
  if (absorbed.length === 0) {
    return { kind: 'no_absorbed_type' };
  }
  if (absorbed.some(({ typeId }) => typeId === survivor.typeId)) {
    return { kind: 'survivor_absorbed' };
  }
  const twice = absorbed.find(
    ({ typeId }, index) => absorbed.findIndex((other) => other.typeId === typeId) !== index,
  );
  return twice === undefined ? undefined : { kind: 'type_given_twice', typeId: twice.typeId };
}

/**
 * The rows of `given`, locked until the end of the transaction in identifier order, so
 * that two merges never wait for each other.
 */
async function lockedTypes(
  tx: Transaction,
  given: readonly MergedType[],
): Promise<ReadonlyMap<string, EventTypeRow>> {
  const typeIds = given.map(({ typeId }) => typeId);
  const rows = await tx
    .select()
    .from(eventTypes)
    .where(inArray(eventTypes.id, typeIds))
    .orderBy(asc(eventTypes.id))
    .for('update');
  return new Map(rows.map((row) => [row.id, row]));
}

/** The locked type of `given`, if it exists and is a validated research type (CL-TAX-20). */
function mergeable(
  locked: ReadonlyMap<string, EventTypeRow>,
  { typeId, expectedVersion }: MergedType,
): Result<Party, MergeRefusal> {
  const row = locked.get(typeId);
  if (row === undefined) {
    return err({ kind: 'no_longer_exists', typeId });
  }
  if (row.status !== 'validated') {
    return err({ kind: 'not_validated', typeId, status: row.status });
  }
  return row.calendarDerivation === null
    ? ok({ row, expectedVersion })
    : err({ kind: 'calendar_derived', typeId });
}

/** What is wrong with the merged sheet of `request` for `survivor`, if anything (TAX-01, TAX-12). */
async function sheetRefusal(
  tx: Transaction,
  survivor: EventTypeRow,
  request: TypeMerge,
): Promise<MergeRefusal | undefined> {
  const fields = await fieldErrors(tx, request.sheet, survivor.switchedOffCriterion);
  if (fields !== undefined) {
    return { kind: 'invalid_fields', fields };
  }
  // The content as a version keeps it, typed as a row is: its fields were checked above.
  const missing = missingSheetElements(SHEET_CONTENT.parse(sheetColumns(request.sheet, false)));
  if (missing.length > 0) {
    return { kind: 'incomplete_sheet', missing };
  }
  const unconfirmed = checklistFor(survivor).filter((point) => !request.confirmed.includes(point));
  return unconfirmed.length > 0 ? { kind: 'unconfirmed_points', unconfirmed } : undefined;
}

/**
 * The types of `request`, locked, survivor first, if each one is a validated research
 * type, checked type by type: gone, not validated, calendar-derived.
 */
async function lockedParties(
  tx: Transaction,
  request: TypeMerge,
): Promise<Result<readonly [Party, ...Party[]], MergeRefusal>> {
  const locked = await lockedTypes(tx, [request.survivor, ...request.absorbed]);
  const survivor = mergeable(locked, request.survivor);
  if (!survivor.ok) {
    return survivor;
  }
  const parties: [Party, ...Party[]] = [survivor.value];
  for (const given of request.absorbed) {
    const party = mergeable(locked, given);
    if (!party.ok) {
      return party;
    }
    parties.push(party.value);
  }
  return ok(parties);
}

/**
 * The types of `request`, locked, once every check has passed, in the order of
 * `validate` (CL-IHM-18): the choice of types; type by type, gone, not validated,
 * calendar-derived; a stale version of any type; then the merged sheet.
 */
async function checkedParties(
  tx: Transaction,
  request: TypeMerge,
): Promise<Result<Parties, MergeRefusal>> {
  const selection = selectionRefusal(request);
  if (selection !== undefined) {
    return err(selection);
  }
  const parties = await lockedParties(tx, request);
  if (!parties.ok) {
    return parties;
  }
  const stale = parties.value.find(
    ({ row, expectedVersion }) => row.rowVersion !== expectedVersion,
  );
  if (stale !== undefined) {
    return err(changedElsewhere(stale.row));
  }
  const [{ row: survivor }, ...absorbed] = parties.value;
  const refusal = await sheetRefusal(tx, survivor, request);
  return refusal === undefined
    ? ok({ survivor, absorbed: absorbed.map(({ row }) => row) })
    : err(refusal);
}

/** The instant of a merge and the request it saves. */
type Act = Readonly<{ request: TypeMerge; at: Date }>;

/** The row that the versioned save of a locked type gave: a refusal there is a bug. */
function savedRow(
  saved: Result<EventTypeRow, ChangedElsewhere<EventTypeRow> | NoLongerExists>,
  typeId: string,
): EventTypeRow {
  if (!saved.ok) {
    throw new Error(`The locked type ${typeId} was refused its save: ${saved.error.kind}.`);
  }
  return saved.value;
}

/**
 * Saves the merged sheet as the next version of `survivor`, its switched-off criterion
 * kept (CL-TAX-06, CL-TAX-17), with the version of kind `merge` and the substantive
 * history entry, neither with a reason nor a scope (TAX-21, TAX-24, TAX-27).
 */
async function saveSurvivor(
  tx: Transaction,
  survivor: EventTypeRow,
  { request, at }: Act,
): Promise<Pick<Merged, 'survivor' | 'version'>> {
  const versionNumber = VERSION_NUMBER.parse(survivor.currentVersionNumber) + 1;
  const after = savedRow(
    await updateVersioned(tx, eventTypes, {
      where: eq(eventTypes.id, survivor.id),
      expectedVersion: survivor.rowVersion,
      set: {
        ...sheetColumns(request.sheet, false),
        switchedOffCriterion: survivor.switchedOffCriterion,
        currentVersionNumber: versionNumber,
      },
    }),
    survivor.id,
  );
  const [version] = await tx
    .insert(typeSheetVersions)
    .values({
      eventTypeId: survivor.id,
      versionNumber,
      createdAt: at,
      kind: 'merge',
      mergeCoversUnion: request.coverage.coversUnion,
      isBroadening: request.coverage.coversMore,
      content: sheetContent(after),
    })
    .returning({ id: typeSheetVersions.id, versionNumber: typeSheetVersions.versionNumber });
  if (version === undefined) {
    throw new Error(`The insert of the merge version of ${survivor.id} returned no row.`);
  }
  await tx.insert(typeSheetChanges).values({
    eventTypeId: survivor.id,
    changedAt: at,
    changeKind: 'substantive',
    contentBefore: changeContent(survivor),
    contentAfter: changeContent(after),
    resultingVersionNumber: versionNumber,
  });
  return { survivor: after, version };
}

/**
 * Withdraws `type` as merged into the survivor of `request`, its sheet and version kept,
 * with its dated transition and the journal entry of the owner's act, whose subject is the
 * survivor (TAX-27, TAX-31).
 */
async function absorb(tx: Transaction, type: EventTypeRow, { request, at }: Act): Promise<void> {
  const survivorId = request.survivor.typeId;
  savedRow(
    await updateVersioned(tx, eventTypes, {
      where: eq(eventTypes.id, type.id),
      expectedVersion: type.rowVersion,
      set: {
        status: 'withdrawn',
        withdrawalReasonKind: 'merged_into',
        mergedIntoTypeId: survivorId,
      },
    }),
    type.id,
  );
  await tx.insert(eventTypeStatusChanges).values({
    eventTypeId: type.id,
    changedAt: at,
    fromStatus: 'validated',
    toStatus: 'withdrawn',
  });
  await record(tx, { messageKey: 'types_merged', eventTypeId: survivorId });
}

/** The identifiers of the events of the types `typeIds`. */
async function eventIdsOf(tx: Transaction, typeIds: readonly string[]): Promise<number[]> {
  const rows = await tx
    .select({ id: events.id })
    .from(events)
    .where(inArray(events.eventTypeId, [...typeIds]));
  return rows.map(({ id }) => id);
}

/** The number of events that a move to the validated survivor gave: a refusal there is a bug. */
function movedCount(moved: Result<number, Readonly<{ kind: string }>>): number {
  if (!moved.ok) {
    throw new Error(`The survivor of a merge was refused its events: ${moved.error.kind}.`);
  }
  return moved.value;
}

/**
 * Moves the events of the types `absorbedTypeIds` to the survivor of `request` (TAX-27,
 * CL-TAX-08, CL-TAX-22). A merged sheet that covers the union gives every event of the
 * survivor, its own and the attached ones, the merge version, each keeping its mark. One
 * that does not keeps the qualification of each attached event and marks to requalify
 * every event of the survivor not marked yet, the dismissed ones included (TAX-25,
 * CL-TAX-09).
 */
async function moveEvents(
  tx: Transaction,
  request: TypeMerge,
  absorbedTypeIds: readonly string[],
): Promise<Pick<Merged, 'movedEvents' | 'markedToRequalify'>> {
  const survivorId = request.survivor.typeId;
  const attached = await eventIdsOf(tx, absorbedTypeIds);
  if (request.coverage.coversUnion) {
    const own = await eventIdsOf(tx, [survivorId]);
    const movedEvents = movedCount(await reassignType(tx, attached, survivorId));
    await restampSheetVersion(tx, own);
    return { movedEvents, markedToRequalify: 0 };
  }
  const movedEvents = movedCount(await reassignTypeKeepingSheet(tx, attached, survivorId));
  const markedToRequalify = await markTypeLink(tx, { unmarkedOfType: survivorId }, 'to_requalify');
  return { movedEvents, markedToRequalify };
}

/**
 * Merges the validated research types `request.absorbed` into `request.survivor` in the
 * caller's transaction `tx`, only if each type's version is still the one the screen
 * showed (TAX-24, TAX-25, TAX-27, CL-TAX-07, CL-TAX-08, CL-TAX-20, CL-SEN-17, CL-IHM-18).
 * Every check comes before the first write, on the rows locked in identifier order, so
 * that a refusal writes nothing. Refused in this order: no absorbed type, the survivor
 * among the absorbed, a type given twice; type by type, survivor first, a type that is
 * gone, one not validated (an absorbed one is withdrawn) and a calendar-derived one; a
 * stale version of any type, with that type as it now stands; then the merged sheet, field
 * by field as a proposal, an element of TAX-01 left empty, and a point of the survivor's
 * checklist (`checklistFor`) that the owner did not confirm. The merged sheet becomes the
 * survivor's next version, of kind `merge`, whose `merge_covers_union` and `is_broadening`
 * are the owner's two answers, independent of each other, with a substantive history
 * entry; the owner is asked no reason, so both carry none and the entry no scope. Each
 * absorbed type is withdrawn as merged into the survivor, its sheet and versions kept, with
 * its dated transition and one `types_merged` entry of the journal whose subject is the
 * survivor. Its events move to the survivor: when the merged sheet covers the union, every
 * event of the survivor takes the merge version; otherwise the attached ones keep their
 * qualification and every event of the survivor not marked yet is marked to requalify
 * against the merge version, the marks set before kept either way. A full recalculation
 * is requested, cause `taxonomy_changed`. The inherited coverage and the supplements are
 * the screen's, through `backtests` and `recordProposedSupplements` (CL-BKT-06, TAX-26).
 */
export async function merge(
  tx: Transaction,
  request: TypeMerge,
): Promise<Result<Merged, MergeRefusal>> {
  const checked = await checkedParties(tx, request);
  if (!checked.ok) {
    return checked;
  }
  const { survivor, absorbed } = checked.value;
  const act: Act = { request, at: new Date(now()) };
  const saved = await saveSurvivor(tx, survivor, act);
  for (const type of absorbed) {
    await absorb(tx, type, act);
  }
  const absorbedTypeIds = absorbed.map(({ id }) => id);
  const counts = await moveEvents(tx, request, absorbedTypeIds);
  await requestRecalculation(tx, { kind: 'full' }, 'taxonomy_changed');
  return ok({
    ...saved,
    survivorVersionBeforeMerge: VERSION_NUMBER.parse(survivor.currentVersionNumber),
    absorbedTypeIds,
    ...counts,
  });
}
