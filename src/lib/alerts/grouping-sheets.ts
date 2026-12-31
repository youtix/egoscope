// The sheets of a player as the grouping of events reads them (ALE-03, H-ALE-02,
// CL-ALE-13, CL-ALE-21): each sheet's number, the game of its live expected-game entry,
// the events of its sections, and its game at detection, the game it was produced for,
// which does not move with its expected-game block. The rule of the game at detection is
// written here once, for every caller that places an event.
import 'server-only';

import { asc, eq } from 'drizzle-orm';

import {
  alertSheetEvents,
  alertSheetExpectedGames,
  alertSheets,
  alertSheetSections,
} from '@/lib/db';

import { instant } from './sheet-values';

import type { AlertSheetExpectedGameRow } from './types';
import type { Transaction } from '@/lib/db';
import type { GroupingSheet } from '@/lib/stats-engine';
import type { EpochMs } from '@/lib/time';

/** An expected-game entry of a sheet as its game at detection reads it (CL-ALE-21). */
export type DetectionEntry = Readonly<{
  id: number;
  gameId: number | null;
  recordedAt: EpochMs;
}>;

/**
 * A sheet's game at detection (CL-ALE-21): the game of its earliest expected-game entry,
 * by recording instant then id, when that entry was recorded no later than the sheet's
 * production instant; none when that entry is unknown, which names no game, or was
 * recorded later, nor for a sheet without an entry.
 */
export function gameAtDetection(
  entries: readonly DetectionEntry[],
  producedAt: EpochMs,
): number | null {
  const [earliest] = entries.toSorted((left, right) =>
    left.recordedAt === right.recordedAt ? left.id - right.id : left.recordedAt - right.recordedAt,
  );
  return earliest === undefined || earliest.recordedAt > producedAt ? null : earliest.gameId;
}

/** The game of a sheet's live current entry (ALE-15, ALE-23), null while it is unknown. */
function currentGameOf(
  entries: readonly Pick<AlertSheetExpectedGameRow, 'state' | 'gameId'>[],
): number | null {
  return entries.find((entry) => entry.state === 'current')?.gameId ?? null;
}

/**
 * The sheets of the player `playerId`, read in `tx` as the grouping places an event among
 * them (ALE-03, H-ALE-02, CL-ALE-13, CL-ALE-21), by sheet number: the game of the live
 * current entry, null while the expected game is unknown, the events of every section in
 * the order they were placed, and the game at detection that gameAtDetection gives.
 */
export async function groupingSheets(
  tx: Transaction,
  playerId: string,
): Promise<readonly GroupingSheet[]> {
  const ofPlayer = eq(alertSheets.playerId, playerId);
  const sheets = await tx
    .select({ id: alertSheets.id, producedAt: alertSheets.producedAt })
    .from(alertSheets)
    .where(ofPlayer)
    .orderBy(asc(alertSheets.id));
  const entries = await tx
    .select({
      sheetId: alertSheetExpectedGames.alertSheetId,
      id: alertSheetExpectedGames.id,
      state: alertSheetExpectedGames.state,
      gameId: alertSheetExpectedGames.gameId,
      recordedAt: alertSheetExpectedGames.recordedAt,
    })
    .from(alertSheetExpectedGames)
    .innerJoin(alertSheets, eq(alertSheets.id, alertSheetExpectedGames.alertSheetId))
    .where(ofPlayer);
  const placed = await tx
    .select({ sheetId: alertSheetSections.alertSheetId, eventId: alertSheetEvents.playerEventId })
    .from(alertSheetEvents)
    .innerJoin(alertSheetSections, eq(alertSheetSections.id, alertSheetEvents.alertSheetSectionId))
    .innerJoin(alertSheets, eq(alertSheets.id, alertSheetSections.alertSheetId))
    .where(ofPlayer)
    .orderBy(asc(alertSheetEvents.id));
  return sheets.map((sheet) => {
    const own = entries
      .filter((entry) => entry.sheetId === sheet.id)
      .map((entry) => ({ ...entry, recordedAt: instant(entry.recordedAt) }));
    return {
      number: sheet.id,
      playerId,
      expectedGameIdAtDetection: gameAtDetection(own, instant(sheet.producedAt)),
      currentExpectedGameId: currentGameOf(own),
      eventIds: placed.filter((row) => row.sheetId === sheet.id).map((row) => row.eventId),
    };
  });
}
