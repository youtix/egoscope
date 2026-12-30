// The new start of an alert sheet that an erasure took its first event or its initial
// section from (ALE-30, CL-ALE-16): what the sheet becomes, and what it recorded up to then
// and loses. Decided on the rows of one sheet, with no read and no write.
import 'server-only';

import { z } from 'zod';

import type {
  AlertSheetEventRow,
  AlertSheetExpectedGameRow,
  AlertSheetRow,
  AlertSheetSectionRow,
  AlertSheetUpdateRow,
} from './types';

/** The rows of one sheet, as they stand before the erasure deletes anything. */
export type SheetRows = Readonly<{
  sheet: AlertSheetRow;
  sections: readonly AlertSheetSectionRow[];
  sheetEvents: readonly AlertSheetEventRow[];
  updates: readonly AlertSheetUpdateRow[];
  expectedGames: readonly AlertSheetExpectedGameRow[];
}>;

/**
 * What a sheet starts again from (CL-ALE-16): the event it now belongs to with the section
 * that holds it, its new production instant, the section that was the initial one, which goes
 * or becomes a later section, and the expected-game entry that becomes the first one.
 */
export type SheetStart = Readonly<{
  sheetEvent: AlertSheetEventRow;
  section: AlertSheetSectionRow;
  producedAt: Date;
  formerInitial: Readonly<{ section: AlertSheetSectionRow; goes: boolean }> | null;
  firstGame: AlertSheetExpectedGameRow | null;
}>;

/** What is read of the detail of an `attachment_corrected` entry (ALE-31). */
const ATTACHMENT_CORRECTION = z.object({ correction: z.enum(['player', 'type', 'merge']) });
type Correction = z.infer<typeof ATTACHMENT_CORRECTION>['correction'];

type Identified = Readonly<{ id: number }>;
const byId = (first: Identified, second: Identified): number => first.id - second.id;

/** The order in which events joined a sheet, the lowest identifier first at one instant. */
function byJoining(first: AlertSheetEventRow, second: AlertSheetEventRow): number {
  const gap = first.addedAt.getTime() - second.addedAt.getTime();
  return gap === 0 ? byId(first, second) : gap;
}

const initialSectionOf = (rows: SheetRows): AlertSheetSectionRow | undefined =>
  rows.sections.find((section) => section.kind === 'initial');

/** Whether the erasure takes the event the sheet was produced for, or its initial section. */
function hasLostItsStart(
  rows: SheetRows,
  eventId: number,
  goneSectionIds: readonly number[],
): boolean {
  const initial = initialSectionOf(rows);
  if (
    initial === undefined ||
    goneSectionIds.includes(initial.id) ||
    initial.vacatedByEventId === eventId
  ) {
    return true;
  }
  const producedAt = rows.sheet.producedAt.getTime();
  return rows.sheetEvents.some(
    (row) => row.playerEventId === eventId && row.addedAt.getTime() === producedAt,
  );
}

/** The section that holds an event of the sheet, which a foreign key guarantees. */
function sectionHolding(rows: SheetRows, sheetEvent: AlertSheetEventRow): AlertSheetSectionRow {
  const section = rows.sections.find((row) => row.id === sheetEvent.alertSheetSectionId);
  if (section === undefined) {
    throw new Error(
      `The section of alert sheet event ${String(sheetEvent.id)} is not among the rows.`,
    );
  }
  return section;
}

/** The expected-game entry live at an instant: recorded by then, and not yet superseded. */
function gameLiveAt(rows: SheetRows, at: number): AlertSheetExpectedGameRow | null {
  const live = rows.expectedGames.find(
    (entry) =>
      entry.recordedAt.getTime() <= at &&
      (entry.supersededAt === null || entry.supersededAt.getTime() > at),
  );
  return live ?? null;
}

/**
 * The new start of a sheet once an event is erased (ALE-30, CL-ALE-16), or null when the
 * sheet keeps its start, or keeps no other event. It starts again when the event is the one it
 * was produced for, when that event vacated its initial section, or when no initial section is
 * left, `goneSectionIds` being the sections that the erasure deletes: then from the remaining
 * event that joined it first, in whichever section that event sits.
 */
export function sheetStartOf(
  rows: SheetRows,
  eventId: number,
  goneSectionIds: readonly number[],
): SheetStart | null {
  const remaining = rows.sheetEvents.filter((row) => row.playerEventId !== eventId);
  const [sheetEvent] = remaining.toSorted(byJoining);
  if (sheetEvent === undefined || !hasLostItsStart(rows, eventId, goneSectionIds)) {
    return null;
  }

  const section = sectionHolding(rows, sheetEvent);
  const initial = initialSectionOf(rows);
  const formerInitial =
    initial === undefined || initial.id === section.id
      ? null
      : {
          section: initial,
          goes: remaining.every((row) => row.alertSheetSectionId !== initial.id),
        };
  return {
    sheetEvent,
    section,
    producedAt: sheetEvent.addedAt,
    formerInitial,
    firstGame: gameLiveAt(rows, sheetEvent.addedAt.getTime()),
  };
}

/** The correction that an `attachment_corrected` entry records; an unknown detail is a bug. */
function correctionOf(update: AlertSheetUpdateRow): Correction {
  const detail = ATTACHMENT_CORRECTION.safeParse(update.detail);
  if (!detail.success) {
    throw new Error(
      `The attachment correction of alert sheet update ${String(update.id)} is unreadable.`,
    );
  }
  return detail.data.correction;
}

/**
 * The events that a correction to another player or a merge took off the sheet, for the last
 * time, strictly before an instant. A type correction moves an event inside the sheet.
 */
function eventsGoneBefore(
  rows: SheetRows,
  corrections: ReadonlyMap<AlertSheetUpdateRow, Correction>,
  at: number,
): ReadonlySet<number | null> {
  const lastDepartures = new Map<number, number>();
  for (const [{ playerEventId, occurredAt }, correction] of corrections) {
    if (playerEventId === null || correction === 'type') {
      continue;
    }
    const earlier = lastDepartures.get(playerEventId) ?? -Infinity;
    lastDepartures.set(playerEventId, Math.max(earlier, occurredAt.getTime()));
  }
  const present = new Set(rows.sheetEvents.map((row) => row.playerEventId));
  const gone = [...lastDepartures].filter(([id, leftAt]) => leftAt < at && !present.has(id));
  return new Set(gone.map(([id]) => id));
}

/**
 * What a sheet that starts again recorded up to its new production instant, that instant
 * included, and loses (ALE-30, CL-ALE-16), in ascending identifiers. The expected-game entry
 * live at that instant stays, and so do three kinds of update entries: that of a
 * calendar-derived event dropped before it, that of a merge dated before it, and every entry
 * about an event that a correction or a merge took off the sheet before it (ALE-31).
 *
 * It does not single out the entries of the erased event: those go whatever their date, and
 * the caller adds them.
 */
export function recordedUpTo(
  rows: SheetRows,
  start: SheetStart,
): Readonly<{ updateIds: readonly number[]; expectedGameIds: readonly number[] }> {
  const producedAt = start.producedAt.getTime();
  const updates = rows.updates.toSorted(byId);
  const corrections = new Map(
    updates
      .filter((update) => update.kind === 'attachment_corrected')
      .map((update) => [update, correctionOf(update)]),
  );
  const goneEvents = eventsGoneBefore(rows, corrections, producedAt);
  const isDepartureKept = (update: AlertSheetUpdateRow): boolean =>
    update.occurredAt.getTime() < producedAt &&
    (update.kind === 'event_no_longer_applies' || corrections.get(update) === 'merge');

  return {
    updateIds: updates
      .filter((update) => update.occurredAt.getTime() <= producedAt)
      .filter((update) => !goneEvents.has(update.playerEventId) && !isDepartureKept(update))
      .map((update) => update.id),
    expectedGameIds: rows.expectedGames
      .filter((entry) => entry.recordedAt.getTime() <= producedAt)
      .filter((entry) => entry.id !== start.firstGame?.id)
      .map((entry) => entry.id)
      .toSorted((first, second) => first - second),
  };
}
