// What a sheet's page derives on read beside its frozen content (ALE-03, ALE-19,
// H-ALE-02, 09 edge cases): the related sheets of the same player and game, the notices
// of a paused or withdrawn player or a withdrawn type, and whether a frozen profile has
// changed since issue. They sit apart from sheet-detail.ts to keep each file within the
// size limits.
import 'server-only';

import { and, asc, eq } from 'drizzle-orm';

import { alertSheetExpectedGames, alertSheets } from '@/lib/db';
import { getProfile } from '@/lib/sensitivity';
import { relatedSheets } from '@/lib/stats-engine';

import type { SheetSnapshot, SheetState } from './sheet-values';
import type { Database, Transaction } from '@/lib/db';
import type { CalculationValues } from '@/lib/sensitivity';
import type { GroupingSheet } from '@/lib/stats-engine';

/** A connection or the caller's transaction, to read through. */
type Reader = Database | Transaction;

/** A sheet that the page sends the owner to (ALE-03, H-ALE-02): its number and state. */
export type RelatedSheet = SheetState & Readonly<{ number: number }>;

/**
 * A notice about the sheet's subject (09 edge cases, ALE-01): its player paused or
 * withdrawn, or one of its types withdrawn, which the sheet signals while it stays readable.
 */
export type SubjectNotice =
  | Readonly<{ kind: 'player_paused' | 'player_withdrawn' }>
  | Readonly<{ kind: 'type_withdrawn'; eventTypeId: string }>;

/** A player's state and the state of each type of a sheet, as the notices read them. */
export type SubjectStates = Readonly<{
  playerStatus: 'active' | 'paused' | 'withdrawn';
  types: readonly Readonly<{ id: string; status: string }>[];
}>;

/** A sheet as the engine groups it, its grouping game and events, which play no part in a relation, left out. */
function groupingOf(
  sheet: RelatedSheet & Readonly<{ playerId: string; currentExpectedGameId: number | null }>,
): GroupingSheet & RelatedSheet {
  return {
    number: sheet.number,
    status: sheet.status,
    cancellationReason: sheet.cancellationReason,
    playerId: sheet.playerId,
    currentExpectedGameId: sheet.currentExpectedGameId,
    expectedGameIdAtDetection: null,
    eventIds: [],
  };
}

/**
 * The related sheets (ALE-03, H-ALE-02): the other sheets of the player whose current
 * expected game is the sheet's own, `currentExpectedGameId`, by sheet number, none while
 * its game is unknown.
 */
export async function relatedSheetsOf(
  db: Reader,
  sheet: RelatedSheet & Readonly<{ playerId: string; currentExpectedGameId: number | null }>,
): Promise<readonly RelatedSheet[]> {
  const rows = await db
    .select({
      number: alertSheets.id,
      status: alertSheets.status,
      cancellationReason: alertSheets.cancellationReason,
      currentExpectedGameId: alertSheetExpectedGames.gameId,
    })
    .from(alertSheets)
    .leftJoin(
      alertSheetExpectedGames,
      and(
        eq(alertSheetExpectedGames.alertSheetId, alertSheets.id),
        eq(alertSheetExpectedGames.state, 'current'),
      ),
    )
    .where(eq(alertSheets.playerId, sheet.playerId))
    .orderBy(asc(alertSheets.id));
  const others = rows.map((row) => groupingOf({ ...row, playerId: sheet.playerId }));
  return relatedSheets(groupingOf(sheet), others).map(({ number, status, cancellationReason }) => ({
    number,
    status,
    cancellationReason,
  }));
}

// The notice each state of the player gives, none while he is active (JOU-15).
const PLAYER_NOTICES: Readonly<Record<SubjectStates['playerStatus'], readonly SubjectNotice[]>> = {
  active: [],
  paused: [{ kind: 'player_paused' }],
  withdrawn: [{ kind: 'player_withdrawn' }],
};

/** The notices of a paused or withdrawn player and of each withdrawn type (09 edge cases, ALE-01). */
export function subjectNoticesOf(states: SubjectStates): readonly SubjectNotice[] {
  return [
    ...PLAYER_NOTICES[states.playerStatus],
    ...states.types
      .filter((type) => type.status === 'withdrawn')
      .map((type): SubjectNotice => ({ kind: 'type_withdrawn', eventTypeId: type.id })),
  ];
}

/** The figures of a frozen profile that the sheet shows, in a fixed order (ALE-09). */
function frozenFigures(snapshot: SheetSnapshot): readonly unknown[] {
  return [
    snapshot.meanGap,
    snapshot.rangeLow,
    snapshot.rangeHigh,
    snapshot.validCount,
    snapshot.historicalCount,
    snapshot.trackedCount,
    snapshot.excludedCount,
    snapshot.verdictLevel,
    snapshot.verdictDirection,
    snapshot.profileConfidence,
    snapshot.fragile,
  ];
}

/** The same figures of a current profile, in the same order. */
function currentFigures(values: CalculationValues): readonly unknown[] {
  return [
    values.gaps.meanGap,
    values.gaps.rangeLow,
    values.gaps.rangeHigh,
    values.tally.validCount,
    values.tally.historicalValidCount,
    values.tally.trackedValidCount,
    values.tally.excludedCount,
    values.verdict.level,
    values.verdict.direction,
    values.profileConfidence,
    values.isFragile,
  ];
}

/**
 * Whether a section's frozen profile has changed since issue (ALE-19, CL-ALE-07): its
 * stored mark is set, or the player's current default-view profile of the type shows
 * other figures than the frozen ones. A section still being computed has none, and a
 * profile that no longer exists is not compared.
 */
export async function hasProfileChanged(
  db: Reader,
  section: Readonly<{
    playerId: string;
    eventTypeId: string;
    markedAt: Date | null;
    profile: SheetSnapshot | null;
  }>,
): Promise<boolean> {
  if (section.markedAt !== null) {
    return true;
  }
  if (section.profile === null) {
    return false;
  }
  const frozen = frozenFigures(section.profile);
  const current = await getProfile(db, {
    playerId: section.playerId,
    eventTypeId: section.eventTypeId,
  });
  return (
    current !== null &&
    currentFigures(current.values).some((figure, index) => figure !== frozen[index])
  );
}
