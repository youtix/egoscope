// The alert history and its lists (ALE-28, IHM-19, IHM-33, CL-IHM-22): every sheet kept,
// canceled and late ones included, in three sections and under the owner's filters; the
// open sheets that Home lists, the late sheets, and the sheet of an event. Reads only: the
// module rewrites or deletes a sheet only through the erasure of a withdrawal (ALE-30).
import 'server-only';

import { and, asc, eq, gte, inArray, lt } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import {
  alertSheetEvents,
  alertSheetExpectedGames,
  alertSheetOutcomes,
  alertSheets,
  alertSheetSections,
  alertSheetSnapshots,
  cases,
  events,
  eventTypes,
  followedPlayers,
  teams,
  trackedCases,
} from '@/lib/db';

import { expectedGameOf, instant, oncePerCase, snapshotOf } from './sheet-values';

import type { ExpectedGameEntry, SheetSnapshot, SheetState } from './sheet-values';
import type { AlertSheetSnapshotRow } from './types';
import type { Database, Transaction } from '@/lib/db';
import type { EpochMs, InstantPeriod } from '@/lib/time';
import type { SQL } from 'drizzle-orm';

/** A connection or the caller's transaction, to read through. */
type Reader = Database | Transaction;

/**
 * The filters of the alert history (ALE-28, IHM-33), each optional: the player; a type
 * that one of the sheet's sections holds; the verdict level of its frozen initial profile,
 * the verdict at issue; the period, from its first instant included to its end excluded,
 * that the production instant falls in, each bound open when null; the late sheets only.
 */
export type AlertSheetFilters = Readonly<{
  playerId?: string;
  eventTypeId?: string;
  verdict?: AlertSheetSnapshotRow['verdictLevel'];
  period?: InstantPeriod;
  lateOnly?: boolean;
}>;

/**
 * The outcome of a closed sheet as a line shows it (IHM-33, SUI-22, CL-ALE-12): the event
 * whose case it describes, and that case's gap with its status and its category, read live.
 */
export type OutcomeSummary = Readonly<{
  eventId: number;
  caseId: number | null;
  gap: number | null;
  gapStatus: (typeof cases.$inferSelect)['gapStatus'];
  category: (typeof trackedCases.$inferSelect)['category'];
}>;

/**
 * One line of the alert history (IHM-33): the sheet number, the player, the types of its
 * sections in the order they were added, the frozen profile of its initial section with
 * the verdict and the valid cases at issue, or null when the section holds none, its live
 * expected game, its state and late mark and, for a closed sheet only, its outcomes, one
 * per case. `isProfilePending` says whether the initial section still waits for its
 * profile, which is being computed (CL-ALE-27): a section that is frozen without a
 * profile is that of a type with no measured case yet.
 */
export type AlertSheetLine = SheetState &
  Readonly<{
    number: number;
    player: Readonly<{ id: string; displayName: string }>;
    producedAt: EpochMs;
    eventTypes: readonly Readonly<{ id: string; name: string }>[];
    issuedProfile: SheetSnapshot | null;
    isProfilePending: boolean;
    expectedGame: ExpectedGameEntry | null;
    isLate: boolean;
    outcomes: readonly OutcomeSummary[];
  }>;

/**
 * The alert history in its three sections (IHM-33, CL-IHM-22): the open sheets by their
 * expected game's tip-off, the closed and the canceled ones the most recently produced first.
 */
export type AlertHistory = Readonly<{
  open: readonly AlertSheetLine[];
  closed: readonly AlertSheetLine[];
  canceled: readonly AlertSheetLine[];
}>;

/** The sheet an event is on (IHM-32): its number, state and late mark. */
export type SheetOfEvent = SheetState & Readonly<{ number: number; isLate: boolean }>;

const OPEN_PERIOD: InstantPeriod = { from: null, to: null };
const LIVE_STATES = ['current', 'unknown'] as const;
const live = alias(alertSheetExpectedGames, 'live_expected_game');
const opponent = alias(teams, 'opponent');
const initialSection = alias(alertSheetSections, 'initial_section');
const issuedProfile = alias(alertSheetSnapshots, 'issued_profile');

/** The types of each sheet's sections, in the order they were added. */
async function sectionTypesOf(
  db: Reader,
  sheetIds: readonly number[],
): Promise<ReadonlyMap<number, AlertSheetLine['eventTypes']>> {
  const rows = await db
    .select({
      sheetId: alertSheetSections.alertSheetId,
      id: alertSheetSections.eventTypeId,
      name: eventTypes.name,
    })
    .from(alertSheetSections)
    .innerJoin(eventTypes, eq(eventTypes.id, alertSheetSections.eventTypeId))
    .where(inArray(alertSheetSections.alertSheetId, [...sheetIds]))
    .orderBy(asc(alertSheetSections.addedAt), asc(alertSheetSections.id));
  return new Map(
    [...Map.groupBy(rows, (row) => row.sheetId)].map(([sheetId, sectionRows]) => [
      sheetId,
      sectionRows.map(({ id, name }) => ({ id, name })),
    ]),
  );
}

/** The outcomes of each sheet, one per case, read live from its events' current cases. */
async function outcomesOf(
  db: Reader,
  sheetIds: readonly number[],
): Promise<ReadonlyMap<number, readonly OutcomeSummary[]>> {
  const rows = await db
    .select({
      sheetId: alertSheetSections.alertSheetId,
      eventId: events.id,
      caseId: events.caseId,
      gap: cases.normalizedGap,
      gapStatus: cases.gapStatus,
      category: trackedCases.category,
    })
    .from(alertSheetOutcomes)
    .innerJoin(alertSheetEvents, eq(alertSheetEvents.id, alertSheetOutcomes.alertSheetEventId))
    .innerJoin(alertSheetSections, eq(alertSheetSections.id, alertSheetEvents.alertSheetSectionId))
    .innerJoin(events, eq(events.id, alertSheetEvents.playerEventId))
    .leftJoin(cases, eq(cases.id, events.caseId))
    .leftJoin(trackedCases, eq(trackedCases.caseId, cases.id))
    .where(inArray(alertSheetSections.alertSheetId, [...sheetIds]));
  return new Map(
    [...Map.groupBy(rows, (row) => row.sheetId)].map(([sheetId, sheetRows]) => [
      sheetId,
      oncePerCase(
        sheetRows.map(({ eventId, caseId, gap, gapStatus, category }) => ({
          eventId,
          caseId,
          gap,
          gapStatus,
          category,
        })),
      ),
    ]),
  );
}

/** The lines of the sheets that `where` keeps, in no particular order. */
async function readLines(db: Reader, where: SQL | undefined): Promise<AlertSheetLine[]> {
  const rows = await db
    .select({
      sheet: alertSheets,
      displayName: followedPlayers.displayName,
      live,
      opponent,
      profileState: initialSection.profileState,
      issued: issuedProfile,
    })
    .from(alertSheets)
    .innerJoin(followedPlayers, eq(followedPlayers.id, alertSheets.playerId))
    .leftJoin(live, and(eq(live.alertSheetId, alertSheets.id), inArray(live.state, LIVE_STATES)))
    .leftJoin(opponent, eq(opponent.id, live.opponentTeamId))
    .leftJoin(
      initialSection,
      and(eq(initialSection.alertSheetId, alertSheets.id), eq(initialSection.kind, 'initial')),
    )
    .leftJoin(
      issuedProfile,
      and(
        eq(issuedProfile.alertSheetSectionId, initialSection.id),
        eq(issuedProfile.kind, 'profile'),
      ),
    )
    .where(where);
  const types = await sectionTypesOf(
    db,
    rows.map(({ sheet }) => sheet.id),
  );
  const outcomes = await outcomesOf(
    db,
    rows.filter(({ sheet }) => sheet.status === 'closed').map(({ sheet }) => sheet.id),
  );
  return rows.map(({ sheet, displayName, profileState, issued, ...game }) => ({
    number: sheet.id,
    player: { id: sheet.playerId, displayName },
    producedAt: instant(sheet.producedAt),
    eventTypes: types.get(sheet.id) ?? [],
    issuedProfile: issued === null ? null : snapshotOf(issued),
    isProfilePending: profileState === 'pending',
    expectedGame: game.live === null ? null : expectedGameOf(game.live, game.opponent),
    status: sheet.status,
    cancellationReason: sheet.cancellationReason,
    isLate: sheet.isLate,
    outcomes: outcomes.get(sheet.id) ?? [],
  }));
}

/** A comparison, or `tie` when it finds the two lines equal. */
const orTie = (comparison: number, tie: number): number => (comparison === 0 ? tie : comparison);

/** The most recently produced first, ties by sheet number, the highest first (CL-IHM-22). */
function newestFirst(first: AlertSheetLine, second: AlertSheetLine): number {
  return orTie(second.producedAt - first.producedAt, second.number - first.number);
}

/**
 * The open order (IHM-19, IHM-33, CL-IHM-22): the earliest scheduled start of the
 * expected game first, ties by sheet number; then the sheets with no known expected game,
 * the most recently produced first.
 */
function byTipOff(first: AlertSheetLine, second: AlertSheetLine): number {
  const firstStart = first.expectedGame?.scheduledStartAt ?? null;
  const secondStart = second.expectedGame?.scheduledStartAt ?? null;
  if (firstStart === null || secondStart === null) {
    const knownFirst = firstStart === null ? 1 : -1;
    return firstStart === secondStart ? newestFirst(first, second) : knownFirst;
  }
  return orTie(firstStart - secondStart, first.number - second.number);
}

/** The sheets that hold a section of the type. */
function sheetsWithType(db: Reader, eventTypeId: string) {
  return db
    .select({ id: alertSheetSections.alertSheetId })
    .from(alertSheetSections)
    .where(eq(alertSheetSections.eventTypeId, eventTypeId));
}

/** The SQL of the history's filters (ALE-28, IHM-33). */
function filtersOf(db: Reader, filters: AlertSheetFilters): SQL | undefined {
  const { playerId, eventTypeId, verdict, period, lateOnly } = filters;
  const { from, to } = period ?? OPEN_PERIOD;
  return and(
    playerId === undefined ? undefined : eq(alertSheets.playerId, playerId),
    eventTypeId === undefined
      ? undefined
      : inArray(alertSheets.id, sheetsWithType(db, eventTypeId)),
    verdict === undefined ? undefined : eq(issuedProfile.verdictLevel, verdict),
    from === null ? undefined : gte(alertSheets.producedAt, new Date(from)),
    to === null ? undefined : lt(alertSheets.producedAt, new Date(to)),
    lateOnly === true ? eq(alertSheets.isLate, true) : undefined,
  );
}

/**
 * The alert history (ALE-28, IHM-33, CL-IHM-22): every sheet that `filters` keeps — by
 * player, type, verdict at issue, period and late mark —, canceled and late ones
 * included, in three sections: open by its expected game's tip-off, the earliest first,
 * then those with no known expected game, the most recently produced first; closed and
 * canceled, the most recently produced first; ties by sheet number.
 */
export async function list(db: Reader, filters: AlertSheetFilters = {}): Promise<AlertHistory> {
  const lines = await readLines(db, filtersOf(db, filters));
  const inStatus = (status: AlertSheetLine['status']) =>
    lines.filter((line) => line.status === status);
  return {
    open: inStatus('open').toSorted(byTipOff),
    closed: inStatus('closed').toSorted(newestFirst),
    canceled: inStatus('canceled').toSorted(newestFirst),
  };
}

/** The open sheets that Home lists, nearest tip-off first, as the history orders them (IHM-19, CL-IHM-22). */
export async function openSheets(db: Reader): Promise<readonly AlertSheetLine[]> {
  const lines = await readLines(db, eq(alertSheets.status, 'open'));
  return lines.toSorted(byTipOff);
}

/** The late sheets, whatever their state, the most recently produced first (ALE-24, ALE-28). */
export async function lateSheets(db: Reader): Promise<readonly AlertSheetLine[]> {
  const lines = await readLines(db, eq(alertSheets.isLate, true));
  return lines.toSorted(newestFirst);
}

/** The sheet an event is on, or null when it is on none (ALE-03, IHM-32). */
export async function sheetOfEvent(db: Reader, eventId: number): Promise<SheetOfEvent | null> {
  const rows = await db
    .select({
      number: alertSheets.id,
      status: alertSheets.status,
      cancellationReason: alertSheets.cancellationReason,
      isLate: alertSheets.isLate,
    })
    .from(alertSheetEvents)
    .innerJoin(alertSheetSections, eq(alertSheetSections.id, alertSheetEvents.alertSheetSectionId))
    .innerJoin(alertSheets, eq(alertSheets.id, alertSheetSections.alertSheetId))
    .where(eq(alertSheetEvents.playerEventId, eventId));
  return rows[0] ?? null;
}
