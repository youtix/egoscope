// The alert sheets that the erasure of an event concerns (ALE-30, CL-ALE-16): which sheets
// anything links to the event, the lock that keeps them still while an erasure reads and
// deletes them, and their rows, read once before anything goes. Nothing here decides what
// goes, and nothing writes.
import 'server-only';

import { asc, eq, inArray } from 'drizzle-orm';
import { union } from 'drizzle-orm/pg-core';

import {
  alertSheetCaveats,
  alertSheetEvents,
  alertSheetExpectedGames,
  alertSheetOutcomes,
  alertSheets,
  alertSheetSections,
  alertSheetSnapshots,
  alertSheetUpdates,
  events,
} from '@/lib/db';

import type {
  AlertSheetEventRow,
  AlertSheetExpectedGameRow,
  AlertSheetRow,
  AlertSheetSectionRow,
  AlertSheetUpdateRow,
} from './types';
import type { Database, Transaction } from '@/lib/db';

/** A connection or the caller's transaction, to read through. */
type Reader = Database | Transaction;

/**
 * The outcome of an event of a sheet: the event, its case, null when it has none, and the
 * profile after the game that the outcome holds, null when it was recorded without one.
 */
type ConcernedOutcome = Readonly<{
  outcomeId: number;
  eventId: number;
  caseId: number | null;
  snapshotId: number | null;
}>;

/**
 * The rows of a sheet that an erasure concerns (ALE-30, CL-ALE-16), each list in ascending
 * id, but the outcomes in ascending event id, dismissed events included.
 */
export type ConcernedSheet = Readonly<{
  sheet: AlertSheetRow;
  sections: readonly AlertSheetSectionRow[];
  sheetEvents: readonly AlertSheetEventRow[];
  updates: readonly AlertSheetUpdateRow[];
  expectedGames: readonly AlertSheetExpectedGameRow[];
  outcomes: readonly ConcernedOutcome[];
}>;

/**
 * The ids of the sheets that anything links to the event, ascending and each once (ALE-30,
 * CL-ALE-16): the sheets that hold it, that have a section it vacated, or that name it in
 * an update entry or a caveat.
 */
export async function concernedSheetIds(db: Reader, eventId: number): Promise<readonly number[]> {
  const rows = await union(
    db
      .select({ sheetId: alertSheetSections.alertSheetId })
      .from(alertSheetEvents)
      .innerJoin(
        alertSheetSections,
        eq(alertSheetSections.id, alertSheetEvents.alertSheetSectionId),
      )
      .where(eq(alertSheetEvents.playerEventId, eventId)),
    db
      .select({ sheetId: alertSheetSections.alertSheetId })
      .from(alertSheetSections)
      .where(eq(alertSheetSections.vacatedByEventId, eventId)),
    db
      .select({ sheetId: alertSheetUpdates.alertSheetId })
      .from(alertSheetUpdates)
      .where(eq(alertSheetUpdates.playerEventId, eventId)),
    db
      .select({ sheetId: alertSheetCaveats.alertSheetId })
      .from(alertSheetCaveats)
      .where(eq(alertSheetCaveats.playerEventId, eventId)),
  ).orderBy(({ sheetId }) => asc(sheetId));
  return rows.map(({ sheetId }) => sheetId);
}

/**
 * Locks the rows of the sheets that the event concerns, for update and in ascending id,
 * and gives their ids; with no sheet it sends no lock (ALE-30, CL-ALE-16).
 *
 * To be called inside the transaction of an erasure, whose caller must hold the row of the
 * event's player, then the event's: every eraser calls it before its first read of
 * `erasedWith` or `erasurePlan`. The one exception is the re-application of the withdrawals
 * after a restore, which runs alone and holds no player's row. A sheet concerned can belong
 * to another player, which a correction took the event from. The notifications eraser runs
 * before the alerts eraser, for which the call is then a lock already held. The event's
 * row, once locked, keeps any other sheet from entering the list; this lock keeps another
 * event from joining or leaving one of them between two reads.
 */
export async function lockConcernedSheets(
  tx: Transaction,
  eventId: number,
): Promise<readonly number[]> {
  const sheetIds = await concernedSheetIds(tx, eventId);
  if (sheetIds.length === 0) {
    return [];
  }
  const locked = await tx
    .select({ id: alertSheets.id })
    .from(alertSheets)
    .where(inArray(alertSheets.id, [...sheetIds]))
    .orderBy(asc(alertSheets.id))
    .for('update');
  return locked.map(({ id }) => id);
}

/** The events of the sheets, found through their sections, by sheet and in ascending id. */
async function sheetEventsBySheet(
  db: Reader,
  sheetIds: number[],
): Promise<ReadonlyMap<number, readonly AlertSheetEventRow[]>> {
  const rows = await db
    .select({ sheetId: alertSheetSections.alertSheetId, entry: alertSheetEvents })
    .from(alertSheetEvents)
    .innerJoin(alertSheetSections, eq(alertSheetSections.id, alertSheetEvents.alertSheetSectionId))
    .where(inArray(alertSheetSections.alertSheetId, sheetIds))
    .orderBy(asc(alertSheetEvents.id));
  return new Map(
    [...Map.groupBy(rows, (row) => row.sheetId)].map(([sheetId, found]) => [
      sheetId,
      found.map(({ entry }) => entry),
    ]),
  );
}

/** The outcomes of the sheets' events, by sheet and in ascending event id (CL-ALE-25). */
async function outcomesBySheet(
  db: Reader,
  sheetIds: number[],
): Promise<ReadonlyMap<number, readonly ConcernedOutcome[]>> {
  const rows = await db
    .select({
      sheetId: alertSheetSections.alertSheetId,
      outcomeId: alertSheetOutcomes.id,
      eventId: events.id,
      caseId: events.caseId,
      snapshotId: alertSheetSnapshots.id,
    })
    .from(alertSheetOutcomes)
    .innerJoin(alertSheetEvents, eq(alertSheetEvents.id, alertSheetOutcomes.alertSheetEventId))
    .innerJoin(alertSheetSections, eq(alertSheetSections.id, alertSheetEvents.alertSheetSectionId))
    .innerJoin(events, eq(events.id, alertSheetEvents.playerEventId))
    .leftJoin(
      alertSheetSnapshots,
      eq(alertSheetSnapshots.alertSheetOutcomeId, alertSheetOutcomes.id),
    )
    .where(inArray(alertSheetSections.alertSheetId, sheetIds))
    .orderBy(asc(events.id));
  return new Map(
    [...Map.groupBy(rows, (row) => row.sheetId)].map(([sheetId, found]) => [
      sheetId,
      found.map(({ outcomeId, eventId, caseId, snapshotId }) => ({
        outcomeId,
        eventId,
        caseId,
        snapshotId,
      })),
    ]),
  );
}

/**
 * The rows of each sheet that the event concerns, in ascending sheet id, none when no sheet
 * does (ALE-30, CL-ALE-16, CL-ALE-25); each table is read with one statement.
 *
 * It takes no lock. Inside an erasure, the caller must hold the row of the event's player,
 * then the event's, then the rows of the sheets concerned through `lockConcernedSheets`,
 * except that the re-application of the withdrawals after a restore, which runs alone,
 * holds no player's row; a sheet concerned can belong to another player, which a correction
 * took the event from. A preview, outside an erasure, reads without a lock.
 */
export async function concernedSheetsOf(
  db: Reader,
  eventId: number,
): Promise<readonly ConcernedSheet[]> {
  const sheetIds = [...(await concernedSheetIds(db, eventId))];
  if (sheetIds.length === 0) {
    return [];
  }
  const sheets = await db
    .select()
    .from(alertSheets)
    .where(inArray(alertSheets.id, sheetIds))
    .orderBy(asc(alertSheets.id));
  const sections = await db
    .select()
    .from(alertSheetSections)
    .where(inArray(alertSheetSections.alertSheetId, sheetIds))
    .orderBy(asc(alertSheetSections.id));
  const sheetEvents = await sheetEventsBySheet(db, sheetIds);
  const updates = await db
    .select()
    .from(alertSheetUpdates)
    .where(inArray(alertSheetUpdates.alertSheetId, sheetIds))
    .orderBy(asc(alertSheetUpdates.id));
  const expectedGames = await db
    .select()
    .from(alertSheetExpectedGames)
    .where(inArray(alertSheetExpectedGames.alertSheetId, sheetIds))
    .orderBy(asc(alertSheetExpectedGames.id));
  const outcomes = await outcomesBySheet(db, sheetIds);
  return sheets.map((sheet) => ({
    sheet,
    sections: sections.filter((section) => section.alertSheetId === sheet.id),
    sheetEvents: sheetEvents.get(sheet.id) ?? [],
    updates: updates.filter((update) => update.alertSheetId === sheet.id),
    expectedGames: expectedGames.filter((game) => game.alertSheetId === sheet.id),
    outcomes: outcomes.get(sheet.id) ?? [],
  }));
}
