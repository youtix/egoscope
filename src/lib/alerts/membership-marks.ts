// The marks of the sections that a correction of the owner or a merge of two events leaves
// (ALE-31, CL-ALE-16; alert-sheets data model, sections 1.2, 1.4 and 1.9):
// `vacated_by_event_id`, which tells a later erasure which sheet and section go with an
// event. Only that column is written here; no event is moved, and no mark passes from one
// event to another, which the merge does.
import 'server-only';

import { and, eq, isNull, ne, notExists, or } from 'drizzle-orm';

import { alertSheetEvents, alertSheetSections } from '@/lib/db';

import type { Transaction } from '@/lib/db';

/** A detected event's departure from a section of a sheet. */
type Departure = Readonly<{
  sectionId: number;
  wasProducedFor: boolean;
  vacatedByEventId: number;
}>;

/**
 * Marks the section `sectionId`, which a detected event has left, with `vacatedByEventId`
 * (ALE-31, CL-ALE-16) when no event is left in it, a dismissed one included, or when it is
 * the initial section and the sheet was produced for the event that left, even with other
 * events in it. A section already marked keeps its mark, which only an initial section can
 * hold while an event is still there to leave it. No other section is judged.
 *
 * The caller holds, in `tx`, the row of the player and the row of the sheet `for update`,
 * taken before it read or moved anything, and has already deleted the event's
 * `alert_sheet_events` row or moved it to another section. `wasProducedFor` says whether
 * that row's `added_at` was the sheet's `produced_at`, compared as instants.
 * `vacatedByEventId` is the corrected event, or the kept event of a merge: always a
 * detected event, a dropped calendar-derived one leaving no mark.
 */
export async function markSectionLeft(
  tx: Transaction,
  { sectionId, wasProducedFor, vacatedByEventId }: Departure,
): Promise<void> {
  const noEventLeft = notExists(
    tx
      .select({ id: alertSheetEvents.id })
      .from(alertSheetEvents)
      .where(eq(alertSheetEvents.alertSheetSectionId, sectionId)),
  );
  const producedInitial = wasProducedFor ? eq(alertSheetSections.kind, 'initial') : undefined;
  const departureMarks = or(noEventLeft, producedInitial);
  await tx
    .update(alertSheetSections)
    .set({ vacatedByEventId })
    .where(
      and(
        eq(alertSheetSections.id, sectionId),
        departureMarks,
        isNull(alertSheetSections.vacatedByEventId),
      ),
    );
}

/**
 * Clears the mark of the section `sectionId`, which an event joins (ALE-31, CL-ALE-16),
 * unless it is the initial one, which keeps its mark. For an event that a type correction
 * moves inside its sheet: a placement clears the mark itself.
 *
 * The caller holds, in `tx`, the row of the player and the row of the sheet `for update`.
 */
export async function clearMarkOfJoined(tx: Transaction, sectionId: number): Promise<void> {
  await tx
    .update(alertSheetSections)
    .set({ vacatedByEventId: null })
    .where(and(eq(alertSheetSections.id, sectionId), ne(alertSheetSections.kind, 'initial')));
}
