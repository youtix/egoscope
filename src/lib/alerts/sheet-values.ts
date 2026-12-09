// The values that the reads of the alert sheets share (ALE-09 to ALE-12, ALE-15, ALE-23,
// ALE-27, CL-ALE-12): a frozen snapshot, an expected-game entry and the outcomes shown
// once per case, each as a screen reads it, with its instants in epoch milliseconds.
import 'server-only';

import { toEpochMs } from '@/lib/time';

import type { AlertSheetExpectedGameRow, AlertSheetRow, AlertSheetSnapshotRow } from './types';
import type { EpochMs } from '@/lib/time';

/** The instant of a `timestamptz` read back, in epoch milliseconds. */
export const instant = (date: Date): EpochMs => toEpochMs(date.getTime());

/** The instant of a nullable `timestamptz` read back, or null. */
export const instantOrNull = (date: Date | null): EpochMs | null =>
  date === null ? null : instant(date);

/** A sheet's state (ALE-26): its status, and its cancellation reason when it is canceled. */
export type SheetState = Readonly<{
  status: AlertSheetRow['status'];
  cancellationReason: AlertSheetRow['cancellationReason'];
}>;

/**
 * Profile or trend values as they entered the sheet, never rewritten (ALE-09 to ALE-12,
 * ALE-19, ALE-27): the verdict as stored, its level and its direction, null exactly when
 * the level is inconclusive; the profile's own counts and its case threshold in force,
 * null on a trend; the trend's player count, null on a profile; and the display detail
 * kept whole.
 */
export type SheetSnapshot = Readonly<{
  meanGap: number | null;
  rangeLow: number | null;
  rangeHigh: number | null;
  validCount: number;
  historicalCount: number | null;
  trackedCount: number | null;
  excludedCount: number | null;
  playerCount: number | null;
  verdictLevel: AlertSheetSnapshotRow['verdictLevel'];
  verdictDirection: AlertSheetSnapshotRow['verdictDirection'];
  profileConfidence: AlertSheetSnapshotRow['profileConfidence'];
  fragile: boolean | null;
  validCaseThreshold: number | null;
  computedAt: EpochMs;
  detail: unknown;
}>;

/** The snapshot of a stored row (ALE-09, ALE-19). */
export function snapshotOf(row: AlertSheetSnapshotRow): SheetSnapshot {
  return {
    meanGap: row.meanGap,
    rangeLow: row.rangeLow,
    rangeHigh: row.rangeHigh,
    validCount: row.validCount,
    historicalCount: row.historicalCount,
    trackedCount: row.trackedCount,
    excludedCount: row.excludedCount,
    playerCount: row.playerCount,
    verdictLevel: row.verdictLevel,
    verdictDirection: row.verdictDirection,
    profileConfidence: row.profileConfidence,
    fragile: row.fragile,
    validCaseThreshold: row.validCaseThreshold,
    computedAt: instant(row.computedAt),
    detail: row.detail,
  };
}

/** A team as a sheet names it: the opponent of an expected game, the team at production. */
export type TeamRef = Readonly<{ id: number; abbreviation: string; name: string }>;

/**
 * One entry of a sheet's expected-game block (ALE-15, ALE-23, CL-ALE-02): the live one,
 * current or unknown with its reason, or a superseded one with the instant and the reason
 * it was replaced; a game shows its scheduled start as recorded, its opponent and whether
 * it is at home, and the game whose tip-off the reference instant follows. The start and the
 * flag are those the entry recorded, never the game's own now, so that every display, of a
 * live entry or of a struck-through one, passes them to `formatGameTime` and shows the date
 * with "time TBD", never 00:00 (CL-STA-14).
 */
export type ExpectedGameEntry = Readonly<{
  id: number;
  state: AlertSheetExpectedGameRow['state'];
  gameId: number | null;
  scheduledStartAt: EpochMs | null;
  isStartTimeTbd: boolean;
  opponent: TeamRef | null;
  isHome: boolean | null;
  passedGameId: number | null;
  unknownReason: AlertSheetExpectedGameRow['unknownReason'];
  recordedAt: EpochMs;
  supersededAt: EpochMs | null;
  supersessionReason: AlertSheetExpectedGameRow['supersessionReason'];
}>;

/** The entry of a stored row, with its opponent read beside it (ALE-15, ALE-23). */
export function expectedGameOf(
  row: AlertSheetExpectedGameRow,
  opponent: TeamRef | null,
): ExpectedGameEntry {
  return {
    id: row.id,
    state: row.state,
    gameId: row.gameId,
    scheduledStartAt: instantOrNull(row.scheduledStartAt),
    isStartTimeTbd: row.isStartTimeTbd,
    opponent,
    isHome: row.isHome,
    passedGameId: row.passedGameId,
    unknownReason: row.unknownReason,
    recordedAt: instant(row.recordedAt),
    supersededAt: instantOrNull(row.supersededAt),
    supersessionReason: row.supersessionReason,
  };
}

/**
 * The outcomes a sheet shows (ALE-27, CL-ALE-12): one per case, that of the
 * earliest-recorded of the events sharing it, each read in that order, an event without a
 * case showing its own.
 */
export function oncePerCase<T extends Readonly<{ eventId: number; caseId: number | null }>>(
  outcomes: readonly T[],
): readonly T[] {
  const byEvent = outcomes.toSorted((first, second) => first.eventId - second.eventId);
  return byEvent.filter(
    (outcome, index) =>
      outcome.caseId === null ||
      byEvent.findIndex((other) => other.caseId === outcome.caseId) === index,
  );
}
