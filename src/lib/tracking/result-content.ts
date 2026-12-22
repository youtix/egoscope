// The content of a tracked-game result (tracking-and-validation.md §5.1; SUI-19, SUI-20,
// CL-SUI-09, CL-STA-13, CL-TEL-16, CL-TEL-21): identifiers and numbers only, never a text of
// an event or of an article, read in the transaction that stores it, the profile block from
// the profile as the recalculation that measured the case stored it.

import { and, asc, eq, isNull, ne, or } from 'drizzle-orm';

import { isProfiled } from '@/lib/backtests';
import { caseTriggeredCriteria, events, games } from '@/lib/db';
import { baselineInputs, seasonSpans } from '@/lib/games';
import { getProfile } from '@/lib/sensitivity';
import { indicativeComparison, recordingTiming } from '@/lib/stats-engine';
import { now } from '@/lib/time';

import { gamesOfCases } from './expected-games';
import { frozenOf } from './stored-forecast';
import { instantOf, required } from './stored-values';
import { hasVerdictChanged } from './verdict-changed';

import type { TrackedCaseRow, TrackedGameResultRow } from './types';
import type { Transaction } from '@/lib/db';
import type {
  CaseRow,
  CaseStatus,
  CaseStatusReason,
  DoubtfulCaseCriterion,
  ProfileDetail,
} from '@/lib/sensitivity';
import type {
  CaseCategory,
  EngineParams,
  Forecast,
  GapStatus,
  IndicativeSeason,
  ProfileConfidence,
  VerdictDirection,
  VerdictLevel,
} from '@/lib/stats-engine';
import type { EpochMs } from '@/lib/time';

/** The baseline a result shows: its mean, its deviation and its status (SUI-19, STA-21). */
type ResultBaseline = Readonly<{
  mean: number | null;
  deviation: number | null;
  status: NonNullable<CaseRow['baselineStatus']>;
}>;

/** The frozen or late forecast a result shows, with its source (SUI-19). */
type ResultForecast = Pick<
  Forecast,
  'source' | 'level' | 'direction' | 'announcedMeanGap' | 'caseCount'
>;

/** The new state of the default-view profile, and whether its verdict changed (SUI-19, TEL-13). */
type ResultProfile = Readonly<{
  validCount: number;
  meanGap: number | null;
  rangeLow: number | null;
  rangeHigh: number | null;
  verdictLevel: VerdictLevel;
  direction: VerdictDirection | null;
  profileConfidence: ProfileConfidence;
  verdictChanged: boolean;
}>;

/**
 * A tracked-game result as stored and handed to notifications (tracking-and-validation.md
 * §5.1; SUI-19, SUI-20): the case, its player, its remaining events and its type, its
 * measurement, or the reason that replaces it, its frozen or late forecast, its category and
 * the profile after it. The reason of an excluded case is the list of its triggered criteria.
 */
export type TrackedGameResult = Readonly<{
  kind: TrackedGameResultRow['kind'];
  caseId: number;
  playerId: string;
  playerEventIds: readonly number[];
  eventTypeId: string;
  measuredGameId: number | null;
  minutes: number | null;
  performanceIndex: number | null;
  baseline: ResultBaseline | null;
  normalizedGap: number | null;
  gapStatus: GapStatus | null;
  indicativeComparison: number | null;
  caseStatus: CaseStatus;
  statusReason: CaseStatusReason | readonly DoubtfulCaseCriterion[] | null;
  forecast: ResultForecast | null;
  category: CaseCategory | null;
  recordedAfterTipOff: boolean;
  lateForecast: boolean;
  profile: ResultProfile;
  noBacktestYet: boolean;
}>;

/**
 * What a result is built from: its kind, the core case and its tracked case as stored, and
 * its category.
 */
type ResultSource = Readonly<{
  kind: TrackedGameResultRow['kind'];
  row: CaseRow;
  tracked: TrackedCaseRow;
  category: CaseCategory | null;
  isCalendarType: boolean;
  params: EngineParams;
}>;

/**
 * The condition that an event of a case is not dismissed: a calendar-derived event, which
 * has no detection status, or a detected one still standing (CL-DET-15, CL-VUE-03).
 */
export const LIVE_EVENT = or(isNull(events.detectedStatus), ne(events.detectedStatus, 'dismissed'));

/**
 * The case's events not dismissed, the earliest recorded first (CL-VUE-03,
 * events-and-cases.md §2.5).
 */
async function liveEventIds(tx: Transaction, caseId: number): Promise<readonly number[]> {
  const rows = await tx
    .select({ id: events.id })
    .from(events)
    .where(and(eq(events.caseId, caseId), LIVE_EVENT))
    .orderBy(asc(events.createdAt), asc(events.id));
  return rows.map(({ id }) => id);
}

/**
 * The reason that replaces the measurement: the case's own, or the criteria that excluded it,
 * each once, in the order that the stored set declares them, SEN-11 to SEN-17 (SUI-19).
 */
async function statusReasonOf(
  tx: Transaction,
  row: CaseRow,
): Promise<TrackedGameResult['statusReason']> {
  if (row.status !== 'excluded') {
    return row.statusReason;
  }
  const rows = await tx
    .select({ criterion: caseTriggeredCriteria.criterion })
    .from(caseTriggeredCriteria)
    .where(eq(caseTriggeredCriteria.caseId, row.id));
  const triggered = new Set(rows.map(({ criterion }) => criterion));
  return caseTriggeredCriteria.criterion.enumValues.filter((criterion) => triggered.has(criterion));
}

/** The baseline the case was measured against, null without one (SUI-19, STA-21). */
function baselineOf(row: CaseRow): ResultBaseline | null {
  if (row.baselineStatus === null) {
    return null;
  }
  return {
    mean: row.baselineMean,
    deviation: row.baselineStandardDeviation,
    status: row.baselineStatus,
  };
}

/** The frozen or late forecast, null while none is chosen or when it is none (SUI-08 to SUI-10). */
function forecastOf(tracked: TrackedCaseRow): ResultForecast | null {
  const stored = frozenOf(tracked);
  if (stored === null || stored.state === 'none') {
    return null;
  }
  const { source, level, direction, announcedMeanGap, caseCount } = stored.forecast;
  return { source, level, direction, announcedMeanGap, caseCount };
}

/**
 * The indicative comparison of a game measured while its baseline is building, with the
 * player's most recent final regular-season baseline that precedes it, null without one
 * (SUI-20, STA-23, CL-STA-13): every stored season is read, the engine passing over those
 * that do not precede the game, each at the instant of the comparison.
 */
async function indicativeGapOf(
  tx: Transaction,
  row: CaseRow,
  params: EngineParams,
): Promise<number | null> {
  const gameId = required(row.measuredGameId);
  const [game] = await tx
    .select({ season: games.season, phase: games.phase })
    .from(games)
    .where(eq(games.id, gameId));
  const { season, phase } = required(game);
  const at = now();
  const seasons: IndicativeSeason[] = [];
  const spans = await seasonSpans(tx);
  for (const span of spans) {
    const query = { playerId: row.playerId, season: span.season, phase: { regularSeasonAt: at } };
    seasons.push({ season: span.season, ...(await baselineInputs(tx, query, params)) });
  }
  const measuredGame = {
    gameId,
    season,
    phase,
    performanceIndex: required(row.performanceIndex),
  };
  const baselineStatus = required(row.baselineStatus);
  const comparison = indicativeComparison({ measuredGame, baselineStatus, seasons }, params);
  return comparison?.indicativeGap ?? null;
}

/** The profile block of a result from the stored default-view profile (SUI-19, CL-TEL-16). */
async function profileOf(
  tx: Transaction,
  profile: ProfileDetail,
  startAt: EpochMs | null,
): Promise<ResultProfile> {
  const { tally, gaps, verdict, profileConfidence } = profile.values;
  return {
    validCount: tally.validCount,
    meanGap: gaps.meanGap,
    rangeLow: gaps.rangeLow,
    rangeHigh: gaps.rangeHigh,
    verdictLevel: verdict.level,
    direction: verdict.direction,
    profileConfidence,
    verdictChanged: await hasVerdictChanged(tx, profile, startAt),
  };
}

/**
 * The content of the case's result (tracking-and-validation.md §5.1; SUI-19, SUI-20,
 * CL-SUI-09, CL-TEL-16, CL-TEL-21), read in `tx`: its remaining events, its measurement and
 * baseline, the indicative comparison of an indicative result, its reason, its forecast and
 * category, whether it was recorded after tip-off or has a late forecast, the default-view
 * profile as stored with whether its verdict changed, and whether the player has no backtest
 * yet, never for a calendar-derived type. Null while no default-view profile is stored: the
 * result then waits for the recalculation that writes it.
 */
export async function resultContent(
  tx: Transaction,
  source: ResultSource,
): Promise<TrackedGameResult | null> {
  const { kind, row, tracked } = source;
  const subject = { playerId: row.playerId, eventTypeId: row.eventTypeId };
  const profile = await getProfile(tx, subject);
  if (profile === null) {
    return null;
  }
  const ofCase = { caseId: row.id, playerId: row.playerId, measuredGameId: row.measuredGameId };
  const gamesByCase = await gamesOfCases(tx, [ofCase]);
  const caseGames = required(gamesByCase.get(row.id));
  const measuredGameStartAt = caseGames.measuredGame?.scheduledStartAt ?? null;
  const expectedGameStartAt = caseGames.expectedGame?.scheduledStartAt ?? null;
  const timing = recordingTiming({
    createdAt: instantOf(row.createdAt),
    measuredGameStartAt,
    expectedGameStartAt,
  });
  return {
    kind,
    caseId: row.id,
    ...subject,
    playerEventIds: await liveEventIds(tx, row.id),
    measuredGameId: row.measuredGameId,
    minutes: row.measuredMinutes,
    performanceIndex: row.performanceIndex,
    baseline: baselineOf(row),
    normalizedGap: row.normalizedGap,
    gapStatus: row.gapStatus,
    indicativeComparison:
      kind === 'indicative' ? await indicativeGapOf(tx, row, source.params) : null,
    caseStatus: row.status,
    statusReason: await statusReasonOf(tx, row),
    forecast: forecastOf(tracked),
    category: source.category,
    recordedAfterTipOff: timing === 'recorded_after_tip_off',
    lateForecast: tracked.forecastState === 'late',
    profile: await profileOf(tx, profile, measuredGameStartAt),
    noBacktestYet: !source.isCalendarType && !(await isProfiled(tx, row.playerId)),
  };
}
