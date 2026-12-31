// One alert sheet in full, as its page shows it (ALE-05 to ALE-28, CL-ALE-07, CL-ALE-12,
// CL-ALE-13, IHM-34): the header, every section with its frozen profile and trend and its
// events read live, the expected-game block with the superseded games, the caveats, the
// update journal in order, the outcomes, and what the page derives on read.
import 'server-only';

import { asc, eq } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import {
  alertSheetCaveats,
  alertSheetExpectedGames,
  alertSheets,
  alertSheetSections,
  alertSheetSnapshots,
  alertSheetUpdates,
  eventTypes,
  followedPlayers,
  teams,
} from '@/lib/db';
import { paths } from '@/lib/navigation';
import { err, ok } from '@/lib/result';

import { hasProfileChanged, relatedSheetsOf, subjectNoticesOf } from './sheet-context';
import { sheetEventsOf, sheetOutcomesOf } from './sheet-events';
import { expectedGameOf, instant, instantOrNull, snapshotOf } from './sheet-values';
import { readUpdateDetail } from './update-detail';

import type { RelatedSheet, SubjectNotice, SubjectStates } from './sheet-context';
import type { SheetEventBlock, SheetOutcome } from './sheet-events';
import type { ExpectedGameEntry, SheetSnapshot, SheetState, TeamRef } from './sheet-values';
import type { AlertSheetCaveatRow, AlertSheetSectionRow } from './types';
import type { UpdateDetail } from './update-detail';
import type { Database, Transaction } from '@/lib/db';
import type { Result } from '@/lib/result';
import type { EpochMs } from '@/lib/time';
import type { Route } from 'next';

/** A connection or the caller's transaction, to read through. */
type Reader = Database | Transaction;

/**
 * A section of a sheet (ALE-05, ALE-19, ALE-20, ALE-31): its kind, type and date, its
 * profile state with the frozen profile and trend, its notices, whether its profile has
 * changed since issue with the link to the player's current profile of its type, and its
 * events in the order they joined it.
 */
export type SheetSection = Readonly<{
  id: number;
  kind: AlertSheetSectionRow['kind'];
  eventTypeId: string;
  eventTypeName: string;
  addedAt: EpochMs;
  profileState: AlertSheetSectionRow['profileState'];
  frozenAt: EpochMs | null;
  profileStatusNotice: AlertSheetSectionRow['profileStatusNotice'];
  typeNotCovered: boolean;
  profile: SheetSnapshot | null;
  trend: SheetSnapshot | null;
  profileChangedSinceIssue: boolean;
  currentProfileLink: Route<`/players/${string}/profiles/${string}`>;
  events: readonly SheetEventBlock[];
}>;

/** A caveat the sheet shows (ALE-16). */
type SheetCaveat = Readonly<{
  id: number;
  kind: AlertSheetCaveatRow['kind'];
  eventTypeId: string | null;
  playerEventId: number | null;
  knownContextReasons: AlertSheetCaveatRow['knownContextReasons'];
  computedAt: EpochMs;
}>;

/** One dated entry of the update journal (ALE-20 to ALE-31, CL-ALE-12), its detail typed by its kind. */
export type SheetUpdate = Readonly<{
  id: number;
  occurredAt: EpochMs;
  playerEventId: number | null;
  sectionId: number | null;
}> &
  UpdateDetail;

/**
 * The header's summary, read from the frozen initial section (ALE-07, CL-ALE-07): its
 * type, its frozen profile, null while it is being computed, and the sheet's first
 * expected-game entry.
 */
type SheetSummary = Readonly<{
  eventTypeId: string;
  eventTypeName: string;
  profile: SheetSnapshot | null;
  expectedGame: ExpectedGameEntry | null;
}>;

/** An alert sheet in full (ALE-28, IHM-34). */
export type AlertSheetDetail = SheetState &
  Readonly<{
    number: number;
    player: Readonly<{ id: string; displayName: string }>;
    teamAtProduction: TeamRef | null;
    producedAt: EpochMs;
    profileValuesEnteredAt: EpochMs | null;
    isLate: boolean;
    caveatsFrozenAt: EpochMs | null;
    summary: SheetSummary | null;
    sections: readonly SheetSection[];
    expectedGames: readonly ExpectedGameEntry[];
    caveats: readonly SheetCaveat[];
    updates: readonly SheetUpdate[];
    outcomes: readonly SheetOutcome[];
    relatedSheets: readonly RelatedSheet[];
    subjectNotices: readonly SubjectNotice[];
  }>;

const opponent = alias(teams, 'opponent');

/** The game of the current expected-game entry, null while the game is unknown (ALE-03). */
function currentGameOf(entries: readonly ExpectedGameEntry[]): number | null {
  return entries.find((entry) => entry.state === 'current')?.gameId ?? null;
}

/** The sections of a sheet with their types and frozen snapshots, in the order they were added. */
async function sectionRowsOf(db: Reader, sheetId: number) {
  const rows = await db
    .select({ section: alertSheetSections, type: eventTypes })
    .from(alertSheetSections)
    .innerJoin(eventTypes, eq(eventTypes.id, alertSheetSections.eventTypeId))
    .where(eq(alertSheetSections.alertSheetId, sheetId))
    .orderBy(asc(alertSheetSections.addedAt), asc(alertSheetSections.id));
  const snapshots = await db
    .select({ snapshot: alertSheetSnapshots })
    .from(alertSheetSnapshots)
    .innerJoin(
      alertSheetSections,
      eq(alertSheetSections.id, alertSheetSnapshots.alertSheetSectionId),
    )
    .where(eq(alertSheetSections.alertSheetId, sheetId));
  const snapshotOfKind = (sectionId: number, kind: 'profile' | 'trend') => {
    const found = snapshots.find(
      ({ snapshot }) => snapshot.alertSheetSectionId === sectionId && snapshot.kind === kind,
    );
    return found === undefined ? null : snapshotOf(found.snapshot);
  };
  return rows.map(({ section, type }) => ({
    section,
    type,
    profile: snapshotOfKind(section.id, 'profile'),
    trend: snapshotOfKind(section.id, 'trend'),
  }));
}

/** The sections of a sheet in full, with their events and their profile change (ALE-19, ALE-20). */
async function sectionsOf(
  db: Reader,
  sheet: Readonly<{ id: number; playerId: string }>,
): Promise<Readonly<{ sections: readonly SheetSection[]; types: SubjectStates['types'] }>> {
  const rows = await sectionRowsOf(db, sheet.id);
  const sheetEvents = await sheetEventsOf(db, sheet.id);
  const sections = await Promise.all(
    rows.map(async ({ section, type, profile, trend }) => ({
      id: section.id,
      kind: section.kind,
      eventTypeId: section.eventTypeId,
      eventTypeName: type.name,
      addedAt: instant(section.addedAt),
      profileState: section.profileState,
      frozenAt: instantOrNull(section.frozenAt),
      profileStatusNotice: section.profileStatusNotice,
      typeNotCovered: section.typeNotCovered,
      profile,
      trend,
      profileChangedSinceIssue: await hasProfileChanged(db, {
        playerId: sheet.playerId,
        eventTypeId: section.eventTypeId,
        markedAt: section.profileChangedSinceIssueAt,
        profile,
      }),
      currentProfileLink: paths.profile(sheet.playerId, section.eventTypeId),
      events: sheetEvents.filter((event) => event.sectionId === section.id),
    })),
  );
  return { sections, types: rows.map(({ type }) => ({ id: type.id, status: type.status })) };
}

/** The expected-game block of a sheet, every entry in the order it was recorded (ALE-15, ALE-23). */
async function expectedGamesOf(db: Reader, sheetId: number): Promise<readonly ExpectedGameEntry[]> {
  const rows = await db
    .select({ entry: alertSheetExpectedGames, opponent })
    .from(alertSheetExpectedGames)
    .leftJoin(opponent, eq(opponent.id, alertSheetExpectedGames.opponentTeamId))
    .where(eq(alertSheetExpectedGames.alertSheetId, sheetId))
    .orderBy(asc(alertSheetExpectedGames.recordedAt), asc(alertSheetExpectedGames.id));
  return rows.map((row) => expectedGameOf(row.entry, row.opponent));
}

/** The caveats of a sheet, in the order they were written (ALE-16). */
async function caveatsOf(db: Reader, sheetId: number): Promise<readonly SheetCaveat[]> {
  const rows = await db
    .select()
    .from(alertSheetCaveats)
    .where(eq(alertSheetCaveats.alertSheetId, sheetId))
    .orderBy(asc(alertSheetCaveats.id));
  return rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    eventTypeId: row.eventTypeId,
    playerEventId: row.playerEventId,
    knownContextReasons: row.knownContextReasons,
    computedAt: instant(row.computedAt),
  }));
}

/** The update journal of a sheet, in the order of its entries (ALE-20 to ALE-31). */
async function updatesOf(db: Reader, sheetId: number): Promise<readonly SheetUpdate[]> {
  const rows = await db
    .select()
    .from(alertSheetUpdates)
    .where(eq(alertSheetUpdates.alertSheetId, sheetId))
    .orderBy(asc(alertSheetUpdates.occurredAt), asc(alertSheetUpdates.id));
  return rows.map((row) => ({
    id: row.id,
    occurredAt: instant(row.occurredAt),
    playerEventId: row.playerEventId,
    sectionId: row.alertSheetSectionId,
    ...readUpdateDetail(row.kind, row.detail),
  }));
}

/** The header of a sheet with its player and team at production, or undefined when there is none. */
async function headerOf(db: Reader, sheetId: number) {
  const rows = await db
    .select({ sheet: alertSheets, player: followedPlayers, team: teams })
    .from(alertSheets)
    .innerJoin(followedPlayers, eq(followedPlayers.id, alertSheets.playerId))
    .leftJoin(teams, eq(teams.id, alertSheets.teamIdAtProduction))
    .where(eq(alertSheets.id, sheetId));
  return rows[0];
}

/**
 * An alert sheet in full (ALE-05 to ALE-28, CL-ALE-07, CL-ALE-10, CL-ALE-12, CL-ALE-13,
 * IHM-34): its header with the summary read from the frozen initial section; every
 * section with its frozen profile and trend and its events read live; the expected-game
 * block with the superseded games and their reasons; the caveats; the update journal in
 * order; the outcomes, one per case; the related sheets of the same player and game; the
 * subject notices; and, per section, whether its profile has changed since issue
 * (ALE-19). A number that no sheet holds, never given or erased, is not found (ALE-30).
 */
export async function get(
  db: Reader,
  sheetId: number,
): Promise<Result<AlertSheetDetail, 'sheet_not_found'>> {
  const header = await headerOf(db, sheetId);
  if (header === undefined) {
    return err('sheet_not_found');
  }
  const { sheet, player, team } = header;
  const { sections, types } = await sectionsOf(db, sheet);
  const expectedGames = await expectedGamesOf(db, sheet.id);
  const initial = sections.find((section) => section.kind === 'initial');
  return ok({
    number: sheet.id,
    player: { id: player.id, displayName: player.displayName },
    teamAtProduction: team,
    producedAt: instant(sheet.producedAt),
    profileValuesEnteredAt: instantOrNull(sheet.profileValuesEnteredAt),
    status: sheet.status,
    cancellationReason: sheet.cancellationReason,
    isLate: sheet.isLate,
    caveatsFrozenAt: instantOrNull(sheet.caveatsFrozenAt),
    summary:
      initial === undefined
        ? null
        : {
            eventTypeId: initial.eventTypeId,
            eventTypeName: initial.eventTypeName,
            profile: initial.profile,
            expectedGame: expectedGames[0] ?? null,
          },
    sections,
    expectedGames,
    caveats: await caveatsOf(db, sheet.id),
    updates: await updatesOf(db, sheet.id),
    outcomes: await sheetOutcomesOf(db, sheet.id),
    relatedSheets: await relatedSheetsOf(db, {
      number: sheet.id,
      status: sheet.status,
      cancellationReason: sheet.cancellationReason,
      playerId: sheet.playerId,
      currentExpectedGameId: currentGameOf(expectedGames),
    }),
    subjectNotices: subjectNoticesOf({ playerStatus: player.status, types }),
  });
}
