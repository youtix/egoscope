// The split of a validated research type into two or more new validated types (TAX-29):
// the new sheets validated in the same act, the original withdrawn, its events marked to
// distribute. The coverage that the new types inherit and the supplementary requests
// that their versions propose are the split screen's (module map section 1.7).
import 'server-only';

import { eq } from 'drizzle-orm';

import {
  events,
  eventTypes,
  eventTypeStatusChanges,
  typeSheetVersions,
  updateVersioned,
} from '@/lib/db';
import { markTypeLink } from '@/lib/events';
import { record } from '@/lib/journal';
import { err, ok } from '@/lib/result';
import { requestRecalculation } from '@/lib/sensitivity';
import { now } from '@/lib/time';

import { allocateIdentifier } from './identifiers';
import { fieldErrors, sheetColumns } from './proposals';
import { sheetContent } from './queries';
import { checklistFor, missingSheetElements } from './validate';

import type { InvalidProposalFields, ProposalFieldErrors, ProposalSheet } from './proposals';
import type { EventTypeRow } from './types';
import type { ChecklistPoint, SheetElement, Validated } from './validate';
import type { NoLongerExists, Transaction } from '@/lib/db';
import type { ChangedElsewhere, Result } from '@/lib/result';

/** One new sheet of a split, with the checklist points that the owner confirmed for it (TAX-12, TAX-29). */
export type SplitSheet = Readonly<{
  sheet: ProposalSheet;
  confirmed: readonly ChecklistPoint[];
}>;

/** The owner's split as its screen sends it (TAX-29, CL-IHM-18). */
export type Split = Readonly<{
  /** The new sheets, two or more, in the order of the screen. */
  sheets: readonly SplitSheet[];
  /** Whether the new types together cover more than the original, so that TAX-24 applies. */
  coversMore: boolean;
  /** The `row_version` of the original that the screen showed. */
  expectedVersion: number;
}>;

/** Why one new sheet cannot be validated. */
export type SplitSheetRefusal =
  | InvalidProposalFields
  | Readonly<{ kind: 'incomplete_sheet'; missing: readonly SheetElement[] }>
  | Readonly<{ kind: 'unconfirmed_points'; unconfirmed: readonly ChecklistPoint[] }>;

/** Why a split is refused. */
export type SplitRefusal =
  | Readonly<{ kind: 'too_few_sheets' }>
  | NoLongerExists
  | Readonly<{ kind: 'not_validated'; status: EventTypeRow['status'] }>
  // The calendar-derived types take part in no split (CL-TAX-20).
  | Readonly<{ kind: 'calendar_derived' }>
  | ChangedElsewhere<EventTypeRow>
  // The first new sheet that cannot be validated, by its index in `Split.sheets`.
  | Readonly<{ kind: 'invalid_sheet'; sheetIndex: number; refusal: SplitSheetRefusal }>;

/**
 * A saved split: the original as it now stands, withdrawn; each new type with its version
 * 1, by its `id`, which `recordProposedSupplements` takes, and its `versionNumber`, in the
 * order of the sheets; and how many events it marked to distribute (TAX-26, TAX-29).
 */
export type SplitMade = Readonly<{
  original: EventTypeRow;
  types: readonly Validated[];
  markedToDistribute: number;
}>;

/** A new sheet that passed its checks, with the identifier allocated for it. */
type CheckedSheet = Readonly<{ id: string; sheet: ProposalSheet }>;

/** What every new type of one split shares. */
type Birth = Readonly<{ original: EventTypeRow; coversMore: boolean; at: Date }>;

// The fewest new types a split gives (TAX-29).
const MIN_SHEETS = 2;
// The version that a split-born type starts with (TAX-20, TAX-29).
const FIRST_VERSION = 1;
const NO_LONGER_EXISTS: NoLongerExists = { kind: 'no_longer_exists' };
const TOO_FEW_SHEETS: SplitRefusal = { kind: 'too_few_sheets' };
const CALENDAR_DERIVED: SplitRefusal = { kind: 'calendar_derived' };
// A split-born type is a research type, whose dating point is the dated press source (CL-TAX-20).
const RESEARCH_CHECKLIST = checklistFor({ calendarDerivation: null });

/** The one row that an insert returned. */
function inserted<T>(rows: readonly T[], what: string): T {
  const [row] = rows;
  if (row === undefined) {
    throw new Error(`The insert of ${what} returned no row.`);
  }
  return row;
}

/**
 * The identifier `id` of `splitSheet`, or why the sheet cannot be validated: its fields
 * as a proposal's (a name with no letter or digit, `id` being none, included), then its
 * completeness, then the points of the checklist that the owner did not confirm (TAX-01,
 * TAX-12, CL-TAX-02, CL-TAX-17).
 */
async function checkedSheet(
  tx: Transaction,
  { sheet, confirmed }: SplitSheet,
  id: string | null,
): Promise<Result<string, SplitSheetRefusal>> {
  const checked = await fieldErrors(tx, sheet, null);
  const fields: ProposalFieldErrors = {
    ...checked,
    ...(checked?.name === undefined && id === null && { name: 'no_letters_or_digits' as const }),
  };
  // A name without an identifier always has its error among the fields.
  if (id === null || Object.keys(fields).length > 0) {
    return err({ kind: 'invalid_fields', fields });
  }
  const missing = missingSheetElements(sheetColumns(sheet, false));
  if (missing.length > 0) {
    return err({ kind: 'incomplete_sheet', missing });
  }
  const unconfirmed = RESEARCH_CHECKLIST.filter((point) => !confirmed.includes(point));
  return unconfirmed.length > 0 ? err({ kind: 'unconfirmed_points', unconfirmed }) : ok(id);
}

/**
 * Each of `sheets` with its identifier, each one free of the types and of the identifiers
 * of the sheets before it; or the refusal of fewer than two sheets, then that of the first
 * sheet that cannot be validated.
 */
async function checkedSheets(
  tx: Transaction,
  sheets: readonly SplitSheet[],
): Promise<Result<readonly CheckedSheet[], SplitRefusal>> {
  if (sheets.length < MIN_SHEETS) {
    return err(TOO_FEW_SHEETS);
  }
  const checked: CheckedSheet[] = [];
  for (const [sheetIndex, splitSheet] of sheets.entries()) {
    const given = checked.map((done) => done.id);
    const id = await checkedSheet(
      tx,
      splitSheet,
      await allocateIdentifier(tx, splitSheet.sheet.name, given),
    );
    if (!id.ok) {
      return err({ kind: 'invalid_sheet', sheetIndex, refusal: id.error });
    }
    checked.push({ id: id.value, sheet: splitSheet.sheet });
  }
  return ok(checked);
}

/**
 * Creates the type of `checked`, validated, born of the split of `birth.original`: its
 * parent's origin, the link to it, one dated transition from none, and version 1 of kind
 * `validation` with the full content of its sheet, broadening when the new types cover
 * more (TAX-10, TAX-15, TAX-20, TAX-24, TAX-29, CL-BKT-06).
 */
async function createSplitType(
  tx: Transaction,
  birth: Birth,
  checked: CheckedSheet,
): Promise<Validated> {
  const type = inserted(
    await tx
      .insert(eventTypes)
      .values({
        ...sheetColumns(checked.sheet, false),
        id: checked.id,
        status: 'validated',
        origin: birth.original.origin,
        splitFromTypeId: birth.original.id,
        currentVersionNumber: FIRST_VERSION,
        createdAt: birth.at,
      })
      .returning(),
    `the type ${checked.id}`,
  );
  await tx.insert(eventTypeStatusChanges).values({
    eventTypeId: type.id,
    changedAt: birth.at,
    fromStatus: null,
    toStatus: 'validated',
  });
  const version = inserted(
    await tx
      .insert(typeSheetVersions)
      .values({
        eventTypeId: type.id,
        versionNumber: FIRST_VERSION,
        createdAt: birth.at,
        kind: 'validation',
        isBroadening: birth.coversMore,
        content: sheetContent(type),
      })
      .returning({ id: typeSheetVersions.id, versionNumber: typeSheetVersions.versionNumber }),
    `the first version of ${type.id}`,
  );
  return { type, version };
}

/** Marks every event of `typeId` to distribute, those already marked included (TAX-29, CL-TAX-09). */
async function markToDistribute(tx: Transaction, typeId: string): Promise<number> {
  const rows = await tx
    .select({ id: events.id })
    .from(events)
    .where(eq(events.eventTypeId, typeId));
  return markTypeLink(
    tx,
    rows.map((row) => row.id),
    'to_distribute',
  );
}

/**
 * The effects of the split of `original`, withdrawn now: its dated transition, the new
 * types, its events marked to distribute, the journal entry and a full recalculation
 * (TAX-10, TAX-29, CL-TAX-09, CL-SEN-17).
 */
async function applySplit(
  tx: Transaction,
  original: EventTypeRow,
  { sheets, coversMore }: Readonly<{ sheets: readonly CheckedSheet[]; coversMore: boolean }>,
): Promise<SplitMade> {
  const at = new Date(now());
  await tx.insert(eventTypeStatusChanges).values({
    eventTypeId: original.id,
    changedAt: at,
    fromStatus: 'validated',
    toStatus: 'withdrawn',
  });
  const types: Validated[] = [];
  for (const checked of sheets) {
    types.push(await createSplitType(tx, { original, coversMore, at }, checked));
  }
  const markedToDistribute = await markToDistribute(tx, original.id);
  await record(tx, { messageKey: 'type_split', eventTypeId: original.id });
  await requestRecalculation(tx, { kind: 'full' }, 'taxonomy_changed');
  return { original, types, markedToDistribute };
}

/**
 * Splits the validated research type `typeId` into the new types of `request.sheets`, in
 * the caller's transaction `tx`, only if its version is still `request.expectedVersion`
 * (TAX-29, CL-IHM-18). Refused with no write, in this order (CL-IHM-34): the type gone,
 * not validated, or calendar-derived (CL-TAX-20); its version moved on, with the type as
 * it now stands, so that no sheet is judged against a type the screen did not show; fewer
 * than two sheets; and the first sheet that cannot be validated, by its index: its fields as a
 * proposal's, its completeness and the points of its checklist that the owner did not
 * confirm (TAX-01, TAX-12, CL-TAX-17). A split withdraws the type, `split_into`, its
 * reason built from the links, with a dated transition; creates each new type validated,
 * with an identifier of CL-TAX-02, the original's origin, `split_from_type_id`, a dated
 * birth from none and version 1 of kind `validation`, a broadening one for every new type
 * when `request.coversMore` (TAX-15, TAX-24, CL-BKT-06); marks every event of the type to
 * distribute, the dismissed and those to requalify included, each keeping its type,
 * version and case until the owner distributes it, so that it counts in no profile of the
 * new types meanwhile (CL-TAX-09, CL-TAX-22); journals the owner's act; and requests a
 * full recalculation, cause `taxonomy_changed` (CL-SEN-17). The coverage that the new
 * types inherit and the supplementary requests of their versions are the split screen's
 * (CL-BKT-06, CL-BKT-25).
 */
export async function split(
  tx: Transaction,
  typeId: string,
  request: Split,
): Promise<Result<SplitMade, SplitRefusal>> {
  const [before] = await tx
    .select()
    .from(eventTypes)
    .where(eq(eventTypes.id, typeId))
    .for('update');
  if (before === undefined) {
    return err(NO_LONGER_EXISTS);
  }
  if (before.status !== 'validated') {
    return err({ kind: 'not_validated', status: before.status });
  }
  if (before.calendarDerivation !== null) {
    return err(CALENDAR_DERIVED);
  }
  // A stale version is left to the save, which refuses it with the type as it now stands,
  // so that the screen never reads a reason drawn from a sheet it did not show (CL-IHM-18).
  const sheets =
    before.rowVersion === request.expectedVersion
      ? await checkedSheets(tx, request.sheets)
      : ok([]);
  if (!sheets.ok) {
    return err(sheets.error);
  }
  const saved = await updateVersioned(tx, eventTypes, {
    where: eq(eventTypes.id, typeId),
    expectedVersion: request.expectedVersion,
    set: { status: 'withdrawn', withdrawalReasonKind: 'split_into' },
  });
  return saved.ok
    ? ok(
        await applySplit(tx, saved.value, { sheets: sheets.value, coversMore: request.coversMore }),
      )
    : err(saved.error);
}
