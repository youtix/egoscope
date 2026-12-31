// What the erasure of an event takes from the alert sheets (ALE-30, CL-ALE-16; alert-sheets.md,
// section 1.9), read before anything is deleted: the plan of each sheet concerned, which the
// erasers apply, and the ids that the notifications and the withdrawal screen read. Nothing
// here writes.
import 'server-only';

import { concernedSheetsOf } from './erase-plan-rows';
import { sheetErasurePlan } from './erase-plan-sheet';

import type { SheetErasurePlan } from './erase-plan-sheet';
import type { Database, Transaction } from '@/lib/db';

/**
 * The sheets that the erasure of an event deletes, those concerned that stay, and every
 * section and update entry that it deletes, those of the deleted sheets included (ALE-30);
 * each list is ascending and holds each id once.
 */
export type ErasedWith = Readonly<{
  sheetIds: readonly number[];
  keptSheetIds: readonly number[];
  sectionIds: readonly number[];
  updateIds: readonly number[];
}>;

/** A connection or the caller's transaction, to read through. */
type Reader = Database | Transaction;

const idsOf = (rows: readonly Readonly<{ id: number }>[]): readonly number[] =>
  rows.map(({ id }) => id);
const ascending = (first: number, second: number): number => first - second;

/**
 * What the erasure of an event does to each sheet it concerns (ALE-30, CL-ALE-16, CL-ALE-25):
 * one plan per sheet, in ascending sheet id, none for an event that no sheet concerns.
 *
 * To be read before the erasure deletes anything, since every test is decided on the rows as
 * they stand then. It writes nothing and takes no lock. Inside an erasure, the caller must
 * hold the row of the event's player, then the event's, then the rows of the sheets concerned
 * through `lockConcernedSheets`, except that the re-application of the withdrawals after a
 * restore, which runs alone, holds no player's row; a sheet concerned can belong to another
 * player, which a correction took the event from. A preview, and the committed step that
 * reads the messages before an erasure, read without a lock.
 */
export async function erasurePlan(
  db: Reader,
  eventId: number,
): Promise<readonly SheetErasurePlan[]> {
  const sheets = await concernedSheetsOf(db, eventId);
  return sheets.map((rows) => sheetErasurePlan(rows, eventId));
}

/**
 * The sheets, the sections and the update entries that the erasure of an event deletes, and
 * the sheets concerned that stay (ALE-30, CL-ALE-16), taken from `erasurePlan`: the
 * notifications find the messages concerned with it, and the withdrawal screen counts from it.
 *
 * To be read before the erasure deletes anything. It writes nothing and takes no lock.
 * Inside an erasure, the caller must hold the row of the event's player, then the event's,
 * then the rows of the sheets concerned through `lockConcernedSheets`, except that the
 * re-application of the withdrawals after a restore, which runs alone, holds no player's row;
 * a sheet concerned can belong to another player, which a correction took the event from. A
 * preview, and the committed step that reads the messages before an erasure, read without a
 * lock.
 */
export async function erasedWith(db: Reader, eventId: number): Promise<ErasedWith> {
  const plans = await erasurePlan(db, eventId);
  const sheetIdsOf = (fate: SheetErasurePlan['fate']): readonly number[] =>
    plans.filter((plan) => plan.fate === fate).map((plan) => plan.rows.sheet.id);
  return {
    sheetIds: sheetIdsOf('goes'),
    keptSheetIds: sheetIdsOf('stays'),
    sectionIds: plans
      .flatMap((plan) => (plan.fate === 'goes' ? idsOf(plan.rows.sections) : plan.sectionIds))
      .toSorted(ascending),
    updateIds: plans
      .flatMap((plan) => (plan.fate === 'goes' ? idsOf(plan.rows.updates) : plan.updateIds))
      .toSorted(ascending),
  };
}
