// What the erasure of an event does to one alert sheet (ALE-30, CL-ALE-16; alert-sheets.md,
// section 1.9): whether the sheet goes whole, and otherwise the sections, the marks, the update
// entries, the outcome and the expected games that it loses. Decided on the rows of the sheet
// as they stand before anything is deleted, with no read and no write.
import 'server-only';

import { gameChainOf } from './erase-game-chain';
import { outcomeMoveOf } from './erase-plan-outcome';
import { recordedUpTo, sheetStartOf } from './erase-plan-start';

import type { ChainEntry } from './erase-game-chain';
import type { OutcomeMove } from './erase-plan-outcome';
import type { ConcernedSheet } from './erase-plan-rows';
import type { SheetStart } from './erase-plan-start';
import type { AlertSheetUpdateRow } from './types';

/** A sheet that the erasure deletes with everything below it. */
type GoingSheet = Readonly<{ fate: 'goes'; rows: ConcernedSheet }>;

/** A sheet that the erasure leaves, and what it takes from it. */
type StayingSheet = Readonly<{
  fate: 'stays';
  rows: ConcernedSheet;
  /** The sections that go. */
  sectionIds: readonly number[];
  /** The sections that stay with an event and lose their `vacated_by_event_id`. */
  unmarkedSectionIds: readonly number[];
  /** What the sheet is initialized again from, or null when it keeps its start. */
  start: SheetStart | null;
  /** The update entries that go. */
  updateIds: readonly number[];
  /** The update entries that stay while their section goes: they lose it first. */
  detachedUpdateIds: readonly number[];
  /** What moves to the next outcome of the case that the event shares, or null (CL-ALE-25). */
  outcomeMove: OutcomeMove | null;
  /** The expected-game entries that go, each with a row. */
  expectedGameIds: readonly number[];
  /** The expected games that the event gave the sheet, those with no row any more included. */
  gameChain: readonly ChainEntry[];
}>;

/**
 * What the erasure of an event does to one sheet (ALE-30, CL-ALE-16), with the rows it was
 * decided on, which are not to be read again once a delete has run. Every list of ids is
 * ascending and holds each id once.
 */
export type SheetErasurePlan = GoingSheet | StayingSheet;

type Identified = Readonly<{ id: number }>;
const idsOf = (rows: readonly Identified[]): readonly number[] => rows.map(({ id }) => id);

/** The ids of the rows that are among `ids`, each once, in the order of the rows. */
const idsAmong = (rows: readonly Identified[], ids: readonly number[]): readonly number[] =>
  idsOf(rows).filter((id) => ids.includes(id));

/** The sections with no remaining event that held the erased one, or that it vacated. */
function sectionsEmptiedBy(
  rows: ConcernedSheet,
  eventId: number,
  occupiedIds: ReadonlySet<number>,
): readonly number[] {
  const own = rows.sheetEvents.find((row) => row.playerEventId === eventId)?.alertSheetSectionId;
  const left = rows.sections.filter(
    (section) => section.id === own || section.vacatedByEventId === eventId,
  );
  return idsOf(left).filter((id) => !occupiedIds.has(id));
}

/**
 * Whether a sheet that keeps no event goes whole: the event is on it, or vacated its initial
 * section, or no section is left. Otherwise it stays, as the canceled sheet of other events.
 */
const isErasedWhole = (
  rows: ConcernedSheet,
  eventId: number,
  goneSectionIds: readonly number[],
): boolean =>
  rows.sheetEvents.some((row) => row.playerEventId === eventId) ||
  rows.sections.some((row) => row.kind === 'initial' && row.vacatedByEventId === eventId) ||
  rows.sections.every((row) => goneSectionIds.includes(row.id));

/** What decides which update entries go from a sheet that stays. */
type UpdateLosses = Readonly<{
  eventId: number;
  sectionIds: readonly number[];
  /** The entries that go for their date, or with the expected games of the event. */
  ruledOutIds: readonly number[];
  /** The entry that moves to another event, or null. */
  movedId: number | null;
}>;

/**
 * The update entries that go, and those that stay while their section goes (ALE-30,
 * CL-ALE-16). An entry goes for its date or with a chain, for naming the event unless it
 * moves to another, and with its section when it names no event, but for the drop of a
 * calendar-derived event, which stays as the entries of a correction do.
 */
function splitUpdates(
  updates: readonly AlertSheetUpdateRow[],
  { eventId, sectionIds, ruledOutIds, movedId }: UpdateLosses,
): Pick<StayingSheet, 'updateIds' | 'detachedUpdateIds'> {
  const hasGoneSection = ({ alertSheetSectionId }: AlertSheetUpdateRow): boolean =>
    alertSheetSectionId !== null && sectionIds.includes(alertSheetSectionId);
  const isErased = (update: AlertSheetUpdateRow): boolean =>
    ruledOutIds.includes(update.id) ||
    (update.playerEventId === eventId && update.id !== movedId) ||
    (update.playerEventId === null &&
      update.kind !== 'event_no_longer_applies' &&
      hasGoneSection(update));
  return {
    updateIds: idsOf(updates.filter((update) => isErased(update))),
    detachedUpdateIds: idsOf(
      updates.filter((update) => hasGoneSection(update) && !isErased(update)),
    ),
  };
}

/**
 * The plan of one sheet that the erasure of an event concerns (ALE-30, CL-ALE-16, CL-ALE-25),
 * decided on its rows alone, each list of which is in ascending id. It throws on a detail of
 * an update entry that the rules of a sheet that stays cannot read; a sheet that goes whole
 * needs none of them.
 */
export function sheetErasurePlan(rows: ConcernedSheet, eventId: number): SheetErasurePlan {
  const remaining = rows.sheetEvents.filter((row) => row.playerEventId !== eventId);
  const occupiedIds = new Set(remaining.map((row) => row.alertSheetSectionId));
  const emptiedIds = sectionsEmptiedBy(rows, eventId, occupiedIds);
  if (remaining.length === 0 && isErasedWhole(rows, eventId, emptiedIds)) {
    return { fate: 'goes', rows };
  }

  const start = sheetStartOf(rows, eventId, emptiedIds);
  const formerIds = start?.formerInitial?.goes === true ? [start.formerInitial.section.id] : [];
  const sectionIds = idsAmong(rows.sections, [...emptiedIds, ...formerIds]);
  const upToStart =
    start === null ? { updateIds: [], expectedGameIds: [] } : recordedUpTo(rows, start);
  const chain = gameChainOf({
    eventId,
    entries: rows.expectedGames,
    updates: rows.updates,
    joinedAt: remaining.map((row) => row.addedAt),
  });
  // an entry that goes for its date neither moves nor stands for the next event's own
  const undated = rows.updates.filter((update) => !upToStart.updateIds.includes(update.id));
  const outcomeMove = outcomeMoveOf({ outcomes: rows.outcomes, updates: undated }, eventId);
  return {
    fate: 'stays',
    rows,
    sectionIds,
    unmarkedSectionIds: idsOf(
      rows.sections
        .filter((row) => row.vacatedByEventId !== null && occupiedIds.has(row.id))
        .filter((row) => start !== null || row.vacatedByEventId === eventId),
    ),
    start,
    ...splitUpdates(rows.updates, {
      eventId,
      sectionIds,
      ruledOutIds: [...upToStart.updateIds, ...chain.updateIds],
      movedId: outcomeMove?.updateId ?? null,
    }),
    outcomeMove,
    expectedGameIds: idsAmong(rows.expectedGames, [
      ...upToStart.expectedGameIds,
      ...chain.entries.map((entry) => entry.entryId),
    ]),
    gameChain: chain.entries,
  };
}
