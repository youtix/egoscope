// The alert sheets that the step after a statistics run closes for a tracked case that left
// awaiting its game (ALE-26, ALE-27, CL-ALE-06, CL-SUI-22): the open sheets of the case's
// events, its dismissed events included, since a sheet whose every non-dismissed event's
// case has left awaiting closes whatever the dismissed ones do, and the last case to leave
// may be one whose events are all dismissed.

import { and, asc, eq, exists } from 'drizzle-orm';

import { close } from '@/lib/alerts';
import { alertSheetEvents, alertSheets, alertSheetSections, events } from '@/lib/db';

import type { Database, Transaction } from '@/lib/db';
import type { Column, SQL } from 'drizzle-orm';

type Reader = Database | Transaction;

/** The open sheets of the events of the case `caseId`, a stored identifier or a column. */
function openSheetsOf(db: Reader, caseId: number | Column) {
  return db
    .selectDistinct({ id: alertSheets.id })
    .from(events)
    .innerJoin(alertSheetEvents, eq(alertSheetEvents.playerEventId, events.id))
    .innerJoin(alertSheetSections, eq(alertSheetSections.id, alertSheetEvents.alertSheetSectionId))
    .innerJoin(alertSheets, eq(alertSheets.id, alertSheetSections.alertSheetId))
    .where(and(eq(events.caseId, caseId), eq(alertSheets.status, 'open')));
}

/**
 * The condition that an event of the case of column `caseId`, dismissed or not, is on an
 * open alert sheet (ALE-26, CL-SUI-22).
 */
export function openSheetExists(db: Database, caseId: Column): SQL {
  return exists(openSheetsOf(db, caseId));
}

/**
 * Closes, once each and in the order of their numbers, the open sheets of the events of the
 * case `caseId`, its dismissed events included (ALE-26, ALE-27, CL-ALE-06, CL-SUI-22):
 * `close` keeps open a sheet of which a case of a non-dismissed event still awaits its game,
 * and freezes the profile as stored.
 */
export async function closeSheetsOfCase(tx: Transaction, caseId: number): Promise<void> {
  const sheets = await openSheetsOf(tx, caseId).orderBy(asc(alertSheets.id));
  for (const { id } of sheets) {
    await close(tx, id);
  }
}
