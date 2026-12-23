// The writes of a placement (ALE-01, ALE-05, ALE-06, ALE-09, ALE-15, ALE-16, ALE-20,
// ALE-24, ALE-26, CL-ALE-09, CL-ALE-14, CL-ALE-17, CL-ALE-21): a new sheet with its initial
// section, its sheet event, its first expected-game entry recorded at its production
// instant, its late mark and its caveats, born closed when its case is already measured;
// or an event joining a sheet of its game, in the section of its type or in a dated
// section of its own, which reopens a canceled or closed sheet and adds its caveats.
import 'server-only';

import { and, asc, eq, ne } from 'drizzle-orm';

import {
  alertSheetEvents,
  alertSheetExpectedGames,
  alertSheets,
  alertSheetSections,
  alertSheetUpdates,
  cases,
  events,
  games,
} from '@/lib/db';
import { isLateSheet } from '@/lib/stats-engine';
import { now } from '@/lib/time';

import { close } from './close';
import { sheetCaveatSet, writeCaveats } from './produce-caveats';
import { expectedGameEntry } from './produce-expected-game';
import { emitJoiningFact, emitSheetFact } from './produce-facts';
import { instant, instantOrNull } from './sheet-values';
import { freezeSection } from './snapshot-detail';

import type { CaveatScope } from './produce-caveats';
import type { EventExpectedGame } from './produce-expected-game';
import type { PlacementTrigger } from './produce-facts';
import type { AlertSheetRow } from './types';
import type { Transaction } from '@/lib/db';
import type { CalendarDerivedEvent, DetectedEvent } from '@/lib/events';
import type { EpochMs } from '@/lib/time';

/** An event that a sheet can hold: a detected or a calendar-derived one (ALE-01, CL-ALE-13). */
export type PlaceableEvent = DetectedEvent | CalendarDerivedEvent;

/** An event placed on a sheet: the sheet and the event (ALE-20), for the messages that name it. */
export type SheetJoining = Readonly<{ sheetId: number; eventId: number }>;

/** The one row that an insert returned, which it always returns. */
function writtenRow<T>(rows: readonly T[], what: string): T {
  const [row] = rows;
  if (row === undefined) {
    throw new Error(`The ${what} written is missing`);
  }
  return row;
}

/** Writes the event in the section `sectionId` at `at`, with its detection confidence at issue (ALE-07, H-ALE-06). */
async function writeSheetEvent(
  tx: Transaction,
  sectionId: number,
  { event, at }: Readonly<{ event: PlaceableEvent; at: Date }>,
): Promise<void> {
  await tx.insert(alertSheetEvents).values({
    alertSheetSectionId: sectionId,
    playerEventId: event.playerEventId,
    addedAt: at,
    detectionConfidenceAtIssue: event.origin === 'detected' ? event.detectionConfidence : null,
  });
}

/** The scheduled start of the measured game of the event's case once file 08 establishes it (SEN-01), null until then. */
async function measuredStartOf(tx: Transaction, eventId: number): Promise<EpochMs | null> {
  const [measured] = await tx
    .select({ start: games.scheduledStartAt })
    .from(events)
    .innerJoin(cases, eq(cases.id, events.caseId))
    .innerJoin(games, eq(games.id, cases.measuredGameId))
    .where(eq(events.id, eventId));
  return measured === undefined ? null : instant(measured.start);
}

/** A new sheet: its event, the player's team at production, and the event's expected game. */
export type Production = Readonly<{
  event: PlaceableEvent;
  teamId: number | null;
  expected: EventExpectedGame;
}>;

/**
 * Produces the sheet of `production` in `tx` at the current instant (ALE-01, ALE-05,
 * ALE-06, ALE-15, ALE-16, ALE-24, CL-ALE-09, CL-ALE-20, CL-ALE-21): its number from the
 * sheets' identity sequence; its initial section, frozen or pending as freezeSection
 * gives it; its sheet event; its first expected-game entry, recorded at its production
 * instant; its late mark from its timing instant, the production instant, against the
 * measured game or else the expected game; its caveats, the late one included; the alert
 * fact as `trigger` says once the initial section's values are in; and the closure, which
 * a sheet whose case is already measured is born with. Gives the sheet's number.
 */
export async function produceSheet(
  tx: Transaction,
  { event, teamId, expected }: Production,
  trigger: PlacementTrigger,
): Promise<number> {
  const at = new Date(now());
  const sheet = writtenRow(
    await tx
      .insert(alertSheets)
      .values({ playerId: event.playerId, teamIdAtProduction: teamId, producedAt: at })
      .returning(),
    'sheet',
  );
  const section = await freezeSection(tx, {
    alertSheetId: sheet.id,
    kind: 'initial',
    eventTypeId: event.eventTypeId,
    playerId: event.playerId,
    at,
  });
  await writeSheetEvent(tx, section.id, { event, at });
  const entry = await expectedGameEntry(tx, { alertSheetId: sheet.id, expected, recordedAt: at });
  await tx.insert(alertSheetExpectedGames).values(entry);
  const isLate = isLateSheet({
    producedAt: instant(at),
    profileValuesEnteredAt: null,
    expectedGameStartAt: instantOrNull(entry.scheduledStartAt ?? null),
    measuredGameStartAt: await measuredStartOf(tx, event.playerEventId),
  });
  await tx.update(alertSheets).set({ isLate }).where(eq(alertSheets.id, sheet.id));
  const caveats = await sheetCaveatSet(tx, { ...sheet, isLate });
  await writeCaveats(tx, { sheetId: sheet.id, caveats, at }, { kind: 'whole' });
  if (section.profileState === 'frozen') {
    await emitSheetFact(tx, { kind: 'alert_sheet_produced', subjectId: sheet.id }, trigger);
  }
  await close(tx, sheet.id);
  return sheet.id;
}

/**
 * The section of the sheet that holds the event's type, the earliest added (ALE-20): the
 * event goes in it, a section that a withdrawal vacated holding an event again, except
 * the initial section, which keeps its mark; otherwise a dated section of its own, frozen
 * at `at`. Gives the section's id.
 */
async function sectionFor(
  tx: Transaction,
  sheet: AlertSheetRow,
  { event, at }: Readonly<{ event: PlaceableEvent; at: Date }>,
): Promise<number> {
  const [existing] = await tx
    .select({ id: alertSheetSections.id })
    .from(alertSheetSections)
    .where(
      and(
        eq(alertSheetSections.alertSheetId, sheet.id),
        eq(alertSheetSections.eventTypeId, event.eventTypeId),
      ),
    )
    .orderBy(asc(alertSheetSections.addedAt), asc(alertSheetSections.id))
    .limit(1);
  const { id } =
    existing ??
    (await freezeSection(tx, {
      alertSheetId: sheet.id,
      kind: 'later_event',
      eventTypeId: event.eventTypeId,
      playerId: event.playerId,
      at,
    }));
  await tx
    .update(alertSheetSections)
    .set({ vacatedByEventId: null })
    .where(and(eq(alertSheetSections.id, id), ne(alertSheetSections.kind, 'initial')));
  return id;
}

/**
 * Reopens a canceled or closed sheet that an event joins (ALE-26, CL-ALE-06, CL-ALE-14),
 * with its `status_changed` entry: its state follows its events, and the closure that
 * follows closes it again once every case has left awaiting its game.
 */
async function reopen(tx: Transaction, sheet: AlertSheetRow, at: Date): Promise<void> {
  await tx
    .update(alertSheets)
    .set({ status: 'open', cancellationReason: null })
    .where(eq(alertSheets.id, sheet.id));
  await tx.insert(alertSheetUpdates).values({
    alertSheetId: sheet.id,
    occurredAt: at,
    kind: 'status_changed',
    detail: { from: sheet.status, to: 'open' },
  });
}

/** Whether the sheet's initial section has its values (ALE-05). */
async function isInitialFrozen(tx: Transaction, sheetId: number): Promise<boolean> {
  const [initial] = await tx
    .select({ profileState: alertSheetSections.profileState })
    .from(alertSheetSections)
    .where(
      and(eq(alertSheetSections.alertSheetId, sheetId), eq(alertSheetSections.kind, 'initial')),
    );
  return initial?.profileState === 'frozen';
}

/** The sheet `sheetId`, locked so that another writer of it waits for this placement. */
async function lockedSheet(tx: Transaction, sheetId: number): Promise<AlertSheetRow> {
  const rows = await tx.select().from(alertSheets).where(eq(alertSheets.id, sheetId)).for('update');
  return writtenRow(rows, 'sheet that an event joins');
}

/** Writes the event in its section of the sheet at `at`, with its `event_added` entry (ALE-20); gives the entry's id. */
async function recordJoining(
  tx: Transaction,
  sheet: AlertSheetRow,
  placed: Readonly<{ event: PlaceableEvent; at: Date }>,
): Promise<number> {
  const sectionId = await sectionFor(tx, sheet, placed);
  await writeSheetEvent(tx, sectionId, placed);
  const rows = await tx
    .insert(alertSheetUpdates)
    .values({
      alertSheetId: sheet.id,
      occurredAt: placed.at,
      kind: 'event_added',
      playerEventId: placed.event.playerEventId,
      alertSheetSectionId: sectionId,
    })
    .returning({ id: alertSheetUpdates.id });
  return writtenRow(rows, 'event_added entry').id;
}

/**
 * Recomputes the caveats of a sheet that an event joined (ALE-16, ALE-19, ALE-20,
 * CL-ALE-07): as a whole before they freeze, and after it only those the event brings,
 * with a `caveats_changed` entry when the stored set changed.
 */
async function rewriteCaveats(
  tx: Transaction,
  sheet: AlertSheetRow,
  { event, at }: Readonly<{ event: PlaceableEvent; at: Date }>,
): Promise<void> {
  const caveats = await sheetCaveatSet(tx, sheet);
  const scope: CaveatScope =
    sheet.caveatsFrozenAt === null
      ? { kind: 'whole' }
      : { kind: 'added', eventTypeId: event.eventTypeId, playerEventId: event.playerEventId };
  if ((await writeCaveats(tx, { sheetId: sheet.id, caveats, at }, scope)) > 0) {
    await tx
      .insert(alertSheetUpdates)
      .values({ alertSheetId: sheet.id, occurredAt: at, kind: 'caveats_changed' });
  }
}

/**
 * Places `event` on the sheet `sheetId` of its game in `tx` (ALE-16, ALE-20, ALE-26,
 * CL-ALE-07, CL-ALE-14, CL-ALE-17): in the section of its type, or in a dated section of its
 * own frozen at the current instant; with its `event_added` entry; a canceled or closed
 * sheet reopened; its caveats rewritten; the fact of the joining as `trigger` says; then
 * the closure. Gives the joining.
 */
export async function joinSheet(
  tx: Transaction,
  { sheetId, event }: Readonly<{ sheetId: number; event: PlaceableEvent }>,
  trigger: PlacementTrigger,
): Promise<SheetJoining> {
  const at = new Date(now());
  const sheet = await lockedSheet(tx, sheetId);
  const updateId = await recordJoining(tx, sheet, { event, at });
  if (sheet.status !== 'open') {
    await reopen(tx, sheet, at);
  }
  await rewriteCaveats(tx, sheet, { event, at });
  const joining = {
    sheetId,
    updateId,
    wasCanceled: sheet.status === 'canceled',
    isInitialFrozen: await isInitialFrozen(tx, sheetId),
  };
  await emitJoiningFact(tx, joining, trigger);
  await close(tx, sheetId);
  return { sheetId, eventId: event.playerEventId };
}
