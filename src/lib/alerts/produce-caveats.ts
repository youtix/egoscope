// The caveats of a sheet (ALE-16, ALE-19, ALE-20, H-ALE-06, D-19, SEN-46, ADR 0016,
// CL-ALE-07, CL-ALE-13): the set is computed from the sheet as stored in the transaction,
// its sections with their frozen snapshots, its events, its expected game, its late mark
// and the sheets related to it, by the engine's rule alone; another function writes the
// rows. A pending section has no values yet, so its caveats are those the engine gives a
// section without a profile. The form of the direction caveat is not stored.
import 'server-only';

import { and, asc, eq } from 'drizzle-orm';

import {
  alertSheetCaveats,
  alertSheetEvents,
  alertSheetExpectedGames,
  alertSheetSections,
  alertSheetSnapshots,
  eventMarks,
  events,
} from '@/lib/db';
import { getParams } from '@/lib/params';
import { expectedGameContext, relatedSheets, sheetCaveats } from '@/lib/stats-engine';
import { getType } from '@/lib/taxonomy';

import { groupingSheets } from './grouping-sheets';
import { expectedGameFacts } from './produce-expected-game';

import type { AlertSheetCaveatRow, AlertSheetRow, AlertSheetSnapshotRow } from './types';
import type { Transaction } from '@/lib/db';
import type {
  Caveat,
  CaveatEvent,
  CaveatProfile,
  CaveatSection,
  CaveatThresholds,
  CaveatTrend,
  GameCriteriaParams,
  Verdict,
} from '@/lib/stats-engine';

/** The sheet whose caveats are computed, as its row stores it. */
type CaveatSheet = Pick<AlertSheetRow, 'id' | 'playerId' | 'isLate'>;

/** A caveat row as it is written and compared. */
type CaveatRow = Pick<
  AlertSheetCaveatRow,
  'alertSheetId' | 'kind' | 'eventTypeId' | 'playerEventId' | 'knownContextReasons' | 'computedAt'
>;

const INCONCLUSIVE: Verdict = { level: 'inconclusive', direction: null };

/** The thresholds and the game criteria that the caveats read, as the parameters stand in `tx`. */
async function caveatParams(
  tx: Transaction,
): Promise<Readonly<{ thresholds: CaveatThresholds; criteria: GameCriteriaParams }>> {
  const params = await getParams(tx);
  return {
    thresholds: {
      minValidCases: params.get('sensitivity.minValidCases'),
      trendMinPlayers: params.get('sensitivity.trendMinPlayers'),
      detectionThreshold: params.get('detection.threshold'),
      confidenceVigilanceMargin: params.get('alerts.confidenceVigilanceMargin'),
    },
    criteria: {
      allPlayoffGamesUnusualStakes: params.get('sensitivity.allPlayoffGamesUnusualStakes'),
      opponentMinGames: params.get('sensitivity.opponentMinGames'),
      opponentWinShareLow: params.get('sensitivity.opponentWinShareLow'),
      opponentWinShareHigh: params.get('sensitivity.opponentWinShareHigh'),
    },
  };
}

/** The events of the sheet, section by section, in the order they were placed, as the caveats read them. */
async function caveatEventsOf(tx: Transaction, sheetId: number) {
  const datingMark = and(
    eq(eventMarks.playerEventId, events.id),
    eq(eventMarks.mark, 'dating_to_verify'),
    eq(eventMarks.status, 'set'),
  );
  const rows = await tx
    .select({
      sectionId: alertSheetEvents.alertSheetSectionId,
      playerEventId: alertSheetEvents.playerEventId,
      detectionConfidence: alertSheetEvents.detectionConfidenceAtIssue,
      origin: events.origin,
      detectedStatus: events.detectedStatus,
      injuryReturn: events.injuryReturn,
      gameStakes: events.gameStakes,
      datingMarkId: eventMarks.id,
    })
    .from(alertSheetEvents)
    .innerJoin(alertSheetSections, eq(alertSheetSections.id, alertSheetEvents.alertSheetSectionId))
    .innerJoin(events, eq(events.id, alertSheetEvents.playerEventId))
    .leftJoin(eventMarks, datingMark)
    .where(eq(alertSheetSections.alertSheetId, sheetId))
    .orderBy(asc(alertSheetEvents.addedAt), asc(alertSheetEvents.id));
  return rows.map((row): CaveatEvent & Readonly<{ sectionId: number }> => ({
    sectionId: row.sectionId,
    playerEventId: row.playerEventId,
    origin: row.origin === 'calendar' ? 'calendar' : 'detected',
    isDismissed: row.detectedStatus === 'dismissed',
    context: { injuryReturn: row.injuryReturn, gameStakes: row.gameStakes },
    detectionConfidence: row.detectionConfidence,
    isDatingToVerify: row.datingMarkId !== null,
  }));
}

/** A stored verdict, a direction exactly when its level is not inconclusive (SEN-24). */
function verdictOf(row: AlertSheetSnapshotRow): Verdict {
  const { verdictLevel: level, verdictDirection: direction } = row;
  return level === 'inconclusive' || direction === null ? INCONCLUSIVE : { level, direction };
}

/** What the snapshot's detail says of an incomplete profile and of its earlier-version cases (SEN-46). */
function detailMarksOf(
  detail: unknown,
): Pick<CaveatProfile, 'isIncomplete' | 'earlierVersionCaseCount'> {
  const marks = new Map<string, unknown>(
    typeof detail === 'object' && detail !== null ? Object.entries(detail) : [],
  );
  const count = marks.get('earlierVersionCaseCount');
  return {
    isIncomplete: marks.get('isIncomplete') === true,
    earlierVersionCaseCount: typeof count === 'number' ? count : 0,
  };
}

/** The frozen profile values that the caveats read (ALE-12, ALE-14, SEN-46). */
function caveatProfileOf(row: AlertSheetSnapshotRow): CaveatProfile {
  return {
    validCount: row.validCount,
    verdict: verdictOf(row),
    profileConfidence: row.profileConfidence,
    ...detailMarksOf(row.detail),
  };
}

/** The frozen trend values that the caveats read (ALE-12, CL-ALE-05). */
function caveatTrendOf(row: AlertSheetSnapshotRow): CaveatTrend {
  return {
    validCount: row.validCount,
    playerCount: row.playerCount ?? 0,
    profileConfidence: row.profileConfidence,
  };
}

/** The sections of the sheet in the order they were added, each with its type's marks, its events and its frozen snapshots. */
async function caveatSectionsOf(
  tx: Transaction,
  sheetId: number,
): Promise<readonly CaveatSection[]> {
  const sections = await tx
    .select()
    .from(alertSheetSections)
    .where(eq(alertSheetSections.alertSheetId, sheetId))
    .orderBy(asc(alertSheetSections.addedAt), asc(alertSheetSections.id));
  const snapshots = await tx
    .select({ snapshot: alertSheetSnapshots })
    .from(alertSheetSnapshots)
    .innerJoin(
      alertSheetSections,
      eq(alertSheetSections.id, alertSheetSnapshots.alertSheetSectionId),
    )
    .where(eq(alertSheetSections.alertSheetId, sheetId));
  const sheetEvents = await caveatEventsOf(tx, sheetId);
  const result: CaveatSection[] = [];
  for (const section of sections) {
    const type = await getType(tx, section.eventTypeId);
    const own = snapshots
      .map((row) => row.snapshot)
      .filter((snapshot) => snapshot.alertSheetSectionId === section.id);
    const profile = own.find((snapshot) => snapshot.kind === 'profile');
    const trend = own.find((snapshot) => snapshot.kind === 'trend');
    result.push({
      eventTypeId: section.eventTypeId,
      isTypeNotCovered: section.typeNotCovered,
      isCalendarDerived: (type?.calendarDerivation ?? null) !== null,
      hasSwitchedOffCriterion: (type?.switchedOffCriterion ?? null) !== null,
      events: sheetEvents.filter((event) => event.sectionId === section.id),
      profile: profile === undefined ? null : caveatProfileOf(profile),
      trend: trend === undefined ? null : caveatTrendOf(trend),
    });
  }
  return result;
}

/**
 * The caveat set of `sheet` as stored in `tx` (ALE-16, H-ALE-02, H-ALE-06, D-19, SEN-46,
 * CL-ALE-13): every caveat that the engine's rule gives its sections, their events and
 * frozen snapshots, the known context of its current expected game, its late mark and
 * whether a related sheet shares its game, with the thresholds in force.
 */
export async function sheetCaveatSet(
  tx: Transaction,
  sheet: CaveatSheet,
): Promise<readonly Caveat[]> {
  const { thresholds, criteria } = await caveatParams(tx);
  const [current] = await tx
    .select({ gameId: alertSheetExpectedGames.gameId, isHome: alertSheetExpectedGames.isHome })
    .from(alertSheetExpectedGames)
    .where(
      and(
        eq(alertSheetExpectedGames.alertSheetId, sheet.id),
        eq(alertSheetExpectedGames.state, 'current'),
      ),
    );
  const gameId = current?.gameId ?? null;
  const facts =
    gameId === null
      ? null
      : await expectedGameFacts(tx, { gameId, isHome: current?.isHome === true });
  const sheets = await groupingSheets(tx, sheet.playerId);
  const hasRelatedSheet = sheets
    .filter((other) => other.number === sheet.id)
    .some((own) => relatedSheets(own, sheets).length > 0);
  const input = {
    sections: await caveatSectionsOf(tx, sheet.id),
    expectedGame: expectedGameContext(facts, criteria),
    isLate: sheet.isLate,
    hasRelatedSheet,
  };
  return sheetCaveats(input, thresholds);
}

/** The row of a caveat of the sheet `sheetId`, computed at `computedAt`. */
function caveatRowOf(sheetId: number, caveat: Caveat, computedAt: Date): CaveatRow {
  return {
    alertSheetId: sheetId,
    kind: caveat.kind,
    eventTypeId: 'eventTypeId' in caveat ? caveat.eventTypeId : null,
    playerEventId: 'playerEventId' in caveat ? caveat.playerEventId : null,
    knownContextReasons: caveat.kind === 'known_context' ? [...caveat.knownContextReasons] : null,
    computedAt,
  };
}

/** What tells two caveat rows apart: their kind, type, event and known-context reasons. */
function keyOf(row: CaveatRow): string {
  return JSON.stringify([row.kind, row.eventTypeId, row.playerEventId, row.knownContextReasons]);
}

/**
 * What a write of a sheet's caveats replaces (ALE-16, ALE-19, ALE-20, CL-ALE-07): the
 * whole set, before the caveats freeze; after the freeze, only what a section added
 * then brings, the caveats of its type and of its event and the several-events caveat.
 */
export type CaveatScope =
  | Readonly<{ kind: 'whole' }>
  | Readonly<{ kind: 'added'; eventTypeId: string; playerEventId: number }>;

/** Whether `row` is one that a section added after the freeze brings (ALE-16, ALE-20). */
function isBroughtBy(row: CaveatRow, scope: CaveatScope): boolean {
  return (
    scope.kind === 'whole' ||
    row.kind === 'several_events' ||
    row.eventTypeId === scope.eventTypeId ||
    row.playerEventId === scope.playerEventId
  );
}

/**
 * Writes `caveats` as the caveats of the sheet `sheetId` at `at` (ALE-16, ALE-19, ALE-20,
 * CL-ALE-07): for the whole set, the rows that no longer apply go and the new ones come;
 * for a section added after the freeze, only its new caveats come and none goes. Gives
 * the number of rows that went or came, zero when the stored set is unchanged.
 */
export async function writeCaveats(
  tx: Transaction,
  { sheetId, caveats, at }: Readonly<{ sheetId: number; caveats: readonly Caveat[]; at: Date }>,
  scope: CaveatScope,
): Promise<number> {
  const stored = await tx
    .select()
    .from(alertSheetCaveats)
    .where(eq(alertSheetCaveats.alertSheetId, sheetId));
  const rows = caveats.map((caveat) => caveatRowOf(sheetId, caveat, at));
  const kept = new Set(rows.map((row) => keyOf(row)));
  const storedKeys = new Set(stored.map((row) => keyOf(row)));
  const gone = scope.kind === 'whole' ? stored.filter((row) => !kept.has(keyOf(row))) : [];
  for (const row of gone) {
    await tx.delete(alertSheetCaveats).where(eq(alertSheetCaveats.id, row.id));
  }
  const added = rows.filter((row) => !storedKeys.has(keyOf(row)) && isBroughtBy(row, scope));
  if (added.length > 0) {
    await tx.insert(alertSheetCaveats).values(added);
  }
  return gone.length + added.length;
}
