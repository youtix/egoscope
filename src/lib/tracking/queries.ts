// The read model of tracking (module map, section 2.5): a tracked case with its expected
// game, recording timing, forecast versions, frozen or late forecast, category history,
// transmitted results and decisions, the tracked cases of a player, and the transmitted
// results. It writes nothing; the expected game, the recording timing and the post-tip-off
// position of each decision are derived on read, never stored (SUI-06, SUI-17, CL-SUI-03).

import { asc, eq, inArray } from 'drizzle-orm';

import {
  caseCategoryChanges,
  cases,
  forecastVersions,
  trackedCaseDecisions,
  trackedCases,
  trackedGameResults,
} from '@/lib/db';
import { isPostTipOffDecision, recordingTiming } from '@/lib/stats-engine';

import { gamesOfCases } from './expected-games';
import { forecastAtTipOff, frozenOf, versionOf } from './stored-forecast';
import { instantOf, instantOrNull, required } from './stored-values';

import type { CaseGames, TrackedGame } from './expected-games';
import type { ForecastAtTipOff, FrozenForecast, StoredForecastVersion } from './stored-forecast';
import type {
  CaseCategoryChangeRow,
  TrackedCaseDecisionRow,
  TrackedCaseRow,
  TrackedGameResultRow,
} from './types';
import type { Database, Transaction } from '@/lib/db';
import type {
  CaseCategory,
  CaseStatus,
  PlayerId,
  RecordingTiming,
  TipOffGames,
} from '@/lib/stats-engine';
import type { EpochMs } from '@/lib/time';
import type { SQL } from 'drizzle-orm';

type Reader = Database | Transaction;

/** A change of a tracked case's category, null when it left the measured status (SUI-21, SUI-22). */
export type CategoryChange = Readonly<{
  changedAt: EpochMs;
  category: CaseCategory | null;
  normalizedGap: number | null;
  gapStatus: CaseCategoryChangeRow['gapStatus'];
}>;

/**
 * A result transmitted about a tracked case (SUI-19, SUI-20): its content, read back whole, is
 * the snapshot of tracking-and-validation.md §5.1, typed `TrackedGameResult` once defined.
 */
export type TransmittedResult = Readonly<{
  id: number;
  trackedCaseId: number;
  caseId: number;
  kind: TrackedGameResultRow['kind'];
  transmittedAt: EpochMs;
  content: unknown;
}>;

/** An owner decision that touched a tracked case, with its derived post-tip-off position (SUI-17, CL-SUI-19). */
export type TrackedDecision = Readonly<{
  id: number;
  kind: TrackedCaseDecisionRow['kind'];
  effect: TrackedCaseDecisionRow['effect'];
  playerEventId: number | null;
  decidedAt: EpochMs;
  replacedGameStartAt: EpochMs | null;
  isPostTipOff: boolean;
}>;

/** One tracked case as the case page, the player page and notifications read it. */
export type TrackedCase = Readonly<{
  id: number;
  caseId: number;
  playerId: PlayerId;
  eventTypeId: string;
  status: CaseStatus;
  createdAt: EpochMs;
  expectedGame: TrackedGame | null;
  measuredGame: TrackedGame | null;
  recordingTiming: RecordingTiming | null;
  forecastVersions: readonly StoredForecastVersion[];
  forecast: FrozenForecast | null;
  forecastAtTipOff: ForecastAtTipOff | null;
  category: CaseCategory | null;
  categoryHistory: readonly CategoryChange[];
  results: readonly TransmittedResult[];
  decisions: readonly TrackedDecision[];
}>;

/** Which transmitted results to read: by their identifiers, of one case, or of one player. */
export type ResultsFilter =
  | Readonly<{ resultIds: readonly number[] }>
  | Readonly<{ caseId: number }>
  | Readonly<{ playerId: PlayerId }>;

/** The scheduled starts of a case's measured and expected games, each null while unknown. */
type TipOffStarts = TipOffGames &
  Readonly<{ measuredGameStartAt: EpochMs | null; expectedGameStartAt: EpochMs | null }>;

type BaseRow = Readonly<{
  tracked: TrackedCaseRow;
  playerId: PlayerId;
  eventTypeId: string;
  status: CaseStatus;
  createdAt: Date;
  measuredGameId: number | null;
}>;

/** The tracked cases that `where` selects on the cases table, in their order of creation. */
async function baseRows(db: Reader, where: SQL): Promise<readonly BaseRow[]> {
  return db
    .select({
      tracked: trackedCases,
      playerId: cases.playerId,
      eventTypeId: cases.eventTypeId,
      status: cases.status,
      createdAt: cases.createdAt,
      measuredGameId: cases.measuredGameId,
    })
    .from(trackedCases)
    .innerJoin(cases, eq(cases.id, trackedCases.caseId))
    .where(where)
    .orderBy(asc(cases.createdAt), asc(trackedCases.id));
}

/** The transmitted results that `where` selects, in the order they were transmitted (SUI-19). */
async function resultsWhere(db: Reader, where: SQL): Promise<readonly TransmittedResult[]> {
  const rows = await db
    .select({ result: trackedGameResults, caseId: trackedCases.caseId })
    .from(trackedGameResults)
    .innerJoin(trackedCases, eq(trackedCases.id, trackedGameResults.trackedCaseId))
    .innerJoin(cases, eq(cases.id, trackedCases.caseId))
    .where(where)
    .orderBy(asc(trackedGameResults.transmittedAt), asc(trackedGameResults.id));
  return rows.map(({ result, caseId }) => ({
    id: result.id,
    trackedCaseId: result.trackedCaseId,
    caseId,
    kind: result.kind,
    transmittedAt: instantOf(result.transmittedAt),
    content: result.content,
  }));
}

/** Groups rows by their tracked case, each group in the order the rows come. */
function byTrackedCase<R extends Readonly<{ trackedCaseId: number }>>(
  rows: readonly R[],
): ReadonlyMap<number, readonly R[]> {
  return Map.groupBy(rows, (row) => row.trackedCaseId);
}

/** The children of the tracked cases, each kind in its order (SUI-09, SUI-17, SUI-21, CL-SUI-10). */
async function childrenOf(db: Reader, ids: readonly number[]) {
  const [versions, changes, transmitted, decisions] = await Promise.all([
    db
      .select()
      .from(forecastVersions)
      .where(inArray(forecastVersions.trackedCaseId, [...ids]))
      .orderBy(asc(forecastVersions.effectiveAt)),
    db
      .select()
      .from(caseCategoryChanges)
      .where(inArray(caseCategoryChanges.trackedCaseId, [...ids]))
      .orderBy(asc(caseCategoryChanges.changedAt), asc(caseCategoryChanges.id)),
    resultsWhere(db, inArray(trackedGameResults.trackedCaseId, [...ids])),
    db
      .select()
      .from(trackedCaseDecisions)
      .where(inArray(trackedCaseDecisions.trackedCaseId, [...ids]))
      .orderBy(asc(trackedCaseDecisions.id)),
  ]);
  return {
    versions: byTrackedCase(versions),
    changes: byTrackedCase(changes),
    results: byTrackedCase(transmitted),
    decisions: byTrackedCase(decisions),
  };
}

type Children = Awaited<ReturnType<typeof childrenOf>>;

function changeOf(row: CaseCategoryChangeRow): CategoryChange {
  return {
    changedAt: instantOf(row.changedAt),
    category: row.category,
    normalizedGap: row.normalizedGap,
    gapStatus: row.gapStatus,
  };
}

function decisionOf(row: TrackedCaseDecisionRow, tipOff: TipOffGames): TrackedDecision {
  const decision = {
    effect: row.effect,
    decidedAt: instantOf(row.decidedAt),
    replacedGameStartAt: instantOrNull(row.replacedGameStartAt),
  };
  return {
    id: row.id,
    kind: row.kind,
    playerEventId: row.playerEventId,
    ...decision,
    isPostTipOff: isPostTipOffDecision(decision, tipOff),
  };
}

/** The scheduled starts that a case's tip-off is judged against (CL-SUI-13). */
function tipOffOf({ expectedGame, measuredGame }: CaseGames): TipOffStarts {
  return {
    measuredGameStartAt: measuredGame?.scheduledStartAt ?? null,
    expectedGameStartAt: expectedGame?.scheduledStartAt ?? null,
  };
}

/** One tracked case read whole from its row, its games and its children. */
function trackedCaseOf(row: BaseRow, games: CaseGames, children: Children): TrackedCase {
  const { tracked } = row;
  const { expectedGame, measuredGame } = games;
  const createdAt = instantOf(row.createdAt);
  const tipOff = tipOffOf(games);
  const forecast = frozenOf(tracked);
  const versions = (children.versions.get(tracked.id) ?? []).map((version) => versionOf(version));
  return {
    id: tracked.id,
    caseId: tracked.caseId,
    playerId: row.playerId,
    eventTypeId: row.eventTypeId,
    status: row.status,
    createdAt,
    expectedGame,
    measuredGame,
    recordingTiming: recordingTiming({ createdAt, ...tipOff }),
    forecastVersions: versions,
    forecast,
    forecastAtTipOff:
      forecast === null
        ? forecastAtTipOff(versions, tipOff.measuredGameStartAt ?? tipOff.expectedGameStartAt)
        : null,
    category: tracked.category,
    categoryHistory: (children.changes.get(tracked.id) ?? []).map((change) => changeOf(change)),
    results: children.results.get(tracked.id) ?? [],
    decisions: (children.decisions.get(tracked.id) ?? []).map((decision) =>
      decisionOf(decision, tipOff),
    ),
  };
}

/**
 * The tracked cases that `where` selects, in their order of creation, each read whole (SUI-03,
 * SUI-06, SUI-09, SUI-10, SUI-17 to SUI-25, CL-SUI-03, CL-SUI-10, CL-SUI-20).
 */
export async function readTrackedCases(db: Reader, where: SQL): Promise<readonly TrackedCase[]> {
  const base = await baseRows(db, where);
  if (base.length === 0) {
    return [];
  }
  const children = await childrenOf(
    db,
    base.map(({ tracked }) => tracked.id),
  );
  const games = await gamesOfCases(
    db,
    base.map(({ tracked, playerId, measuredGameId }) => ({
      caseId: tracked.caseId,
      playerId,
      measuredGameId,
    })),
  );
  return base.map((row) => trackedCaseOf(row, required(games.get(row.tracked.caseId)), children));
}

/**
 * The tracked case of a case, read whole for the case page (SUI-03, SUI-06, SUI-09, SUI-10,
 * SUI-17 to SUI-22, CL-SUI-03, CL-SUI-10, CL-SUI-12, CA-SUI-12): its creation instant, its
 * expected game (the first game of his teams after a detected event's reference instant that
 * he does not miss, the derived game of a calendar-derived one), its measured game, its
 * recording timing against the measured game, else the expected game, its forecast versions,
 * its frozen or late forecast, else the forecast in force at its game's tip-off, its category
 * with its history, its transmitted results and its decisions in their recording order, each
 * with its post-tip-off position. Null for a case that is not tracked, as a historical case is.
 */
export async function trackedCase(db: Reader, caseId: number): Promise<TrackedCase | null> {
  const [found = null] = await readTrackedCases(db, eq(cases.id, caseId));
  return found;
}

/**
 * The tracked cases of a player, in their order of creation, each read as `trackedCase`
 * reads it, for the player page and notifications (SUI-03, SUI-06, SUI-17 to SUI-22); his
 * historical cases have no tracked view.
 */
export async function trackedCasesOfPlayer(
  db: Reader,
  playerId: PlayerId,
): Promise<readonly TrackedCase[]> {
  return readTrackedCases(db, eq(cases.playerId, playerId));
}

/**
 * The transmitted results that the filter selects, in the order they were transmitted, each
 * with its case (SUI-19, SUI-20, CL-SUI-09): by identifier for a notification, of one case
 * for the case page, of one player for the player page.
 */
export async function results(
  db: Reader,
  filter: ResultsFilter,
): Promise<readonly TransmittedResult[]> {
  if ('resultIds' in filter) {
    return resultsWhere(db, inArray(trackedGameResults.id, [...filter.resultIds]));
  }
  if ('caseId' in filter) {
    return resultsWhere(db, eq(trackedCases.caseId, filter.caseId));
  }
  return resultsWhere(db, eq(cases.playerId, filter.playerId));
}
