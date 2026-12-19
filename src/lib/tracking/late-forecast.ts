// The late forecast of a tracked case frozen without one for want of historical data (SUI-10,
// CL-SUI-05, CL-SUI-18): whether that data was available at its measured game's start, and,
// for a case that awaits one, its computation once the data has arrived. Apart from
// forecasts.ts only to keep each file within the size limits.

import { eq } from 'drizzle-orm';

import { isTypeCoveredBefore } from '@/lib/backtests';
import { cases, trackedCases } from '@/lib/db';
import { historicalCaseStatusesAt, listCases, profileValueVersionsUntil } from '@/lib/sensitivity';
import { forecastAt } from '@/lib/stats-engine';
import { getType } from '@/lib/taxonomy';

import { required } from './stored-values';

import type { NewTrackedCaseRow } from './types';
import type { RecordedHistory } from './version-change';
import type { Transaction } from '@/lib/db';
import type { Forecast } from '@/lib/stats-engine';
import type { EpochMs } from '@/lib/time';

/** A player and an event type, whose historical data a forecast reads. */
type Pair = Readonly<{ playerId: string; eventTypeId: string }>;

/** What one run reads once: the historical-only history of a pair, and whether a type is researched. */
export type RunReads = Readonly<{
  historyOf: (pair: Pair) => Promise<RecordedHistory>;
  isResearched: (eventTypeId: string) => Promise<boolean>;
}>;

/** A pair, with whether its type is researched rather than calendar-derived. */
export type JudgedPair = Pair & Readonly<{ isResearched: boolean }>;

/** What the late-forecast check settled: late forecasts given, and cases left without one. */
export type LateSettlement = Readonly<{ late: number; lateWithoutForecast: number }>;

/** `read` of each key computed once, for one run. */
function cached<A, V>(
  keyOf: (arg: A) => string,
  read: (arg: A) => Promise<V>,
): (arg: A) => Promise<V> {
  const known = new Map<string, Promise<V>>();
  return async (arg) => {
    const key = keyOf(arg);
    const found = known.get(key) ?? read(arg);
    known.set(key, found);
    return found;
  };
}

/**
 * What a run at `at` reads, each pair, trend or type once (SUI-08, CL-SUI-05): the
 * historical-only versions of a pair's profile and of its type's trend in force at `at`, and
 * whether a type is researched, which a covering import brings, rather than calendar-derived.
 */
export function runReads(tx: Transaction, at: EpochMs): RunReads {
  const trendOf = cached(
    (eventTypeId: string) => eventTypeId,
    async (eventTypeId) => profileValueVersionsUntil(tx, { eventTypeId }, at),
  );
  const pairOf = cached(
    (pair: Pair) => JSON.stringify([pair.playerId, pair.eventTypeId]),
    async (pair) => profileValueVersionsUntil(tx, pair, at),
  );
  return {
    historyOf: async (pair) => ({
      pairVersions: await pairOf(pair),
      trendVersions: await trendOf(pair.eventTypeId),
    }),
    isResearched: cached(
      (eventTypeId: string) => eventTypeId,
      async (eventTypeId) => required(await getType(tx, eventTypeId)).calendarDerivation === null,
    ),
  };
}

/**
 * The columns of a chosen forecast, frozen at a start or late at its computation, all written in
 * one update as the checks of `tracked_cases` require (SUI-09, SUI-10).
 */
export function chosenColumns(
  state: 'frozen' | 'late',
  forecast: Forecast,
  frozenAt: EpochMs,
): Partial<NewTrackedCaseRow> {
  return {
    forecastState: state,
    forecastSource: forecast.source,
    forecastLevel: forecast.level,
    forecastDirection: forecast.direction,
    announcedMeanGap: forecast.announcedMeanGap,
    forecastCaseCount: forecast.caseCount,
    forecastProfileConfidence: forecast.profileConfidence,
    forecastFrozenAt: new Date(frozenAt),
    awaitingLateForecast: false,
  };
}

/**
 * Whether the pair's historical data was available at `startAt`, as the state stood strictly
 * before it (SUI-10, CL-SUI-05): not for a researched type that no covering period recorded
 * before it (BKT-10), an empty result covering like any other; not when the pair had
 * historical cases then and none had left `awaiting_game`, a case with no history entry then
 * not being measured yet. A calendar-derived type is judged on its cases alone: nothing records
 * yet when its derivation over the covered seasons ended.
 */
export async function wasDataAvailableAt(
  tx: Transaction,
  { isResearched, ...pair }: JudgedPair,
  startAt: EpochMs,
): Promise<boolean> {
  if (isResearched && !(await isTypeCoveredBefore(tx, pair, startAt))) {
    return false;
  }
  const statuses = await historicalCaseStatusesAt(tx, pair, startAt);
  return (
    statuses.length === 0 ||
    statuses.some(({ status }) => status !== null && status !== 'awaiting_game')
  );
}

/**
 * Whether the missing data has arrived at `at` (CL-SUI-05): a researched type is covered, and no
 * current historical case of the pair awaits its game, for its statistics or for the owner.
 */
async function isDataReady(
  tx: Transaction,
  { isResearched, ...pair }: JudgedPair,
  at: EpochMs,
): Promise<boolean> {
  if (isResearched && !(await isTypeCoveredBefore(tx, pair, at))) {
    return false;
  }
  const historical = await listCases(tx, pair, { origin: 'historical' });
  return historical.awaitingGame.length === 0;
}

/**
 * Gives a late forecast to every tracked case that awaits one once its pair's data is ready at
 * `at` (SUI-08, SUI-10, CL-SUI-05): the forecast in force then from the historical-only profile
 * and trend, which never hold the case, frozen at `at` and marked late; when that gives none,
 * the case stays without forecast and awaits no longer.
 */
export async function settleLateForecasts(
  tx: Transaction,
  at: EpochMs,
  reads: RunReads,
): Promise<LateSettlement> {
  const awaiting = await tx
    .select({ id: trackedCases.id, playerId: cases.playerId, eventTypeId: cases.eventTypeId })
    .from(trackedCases)
    .innerJoin(cases, eq(cases.id, trackedCases.caseId))
    .where(eq(trackedCases.awaitingLateForecast, true));
  const settled = { late: 0, lateWithoutForecast: 0 };
  for (const { id, ...pair } of awaiting) {
    const isResearched = await reads.isResearched(pair.eventTypeId);
    if (!(await isDataReady(tx, { ...pair, isResearched }, at))) {
      continue;
    }
    const forecast = forecastAt(await reads.historyOf(pair), at);
    const columns =
      forecast === null ? { awaitingLateForecast: false } : chosenColumns('late', forecast, at);
    await tx.update(trackedCases).set(columns).where(eq(trackedCases.id, id));
    settled[forecast === null ? 'lateWithoutForecast' : 'late'] += 1;
  }
  return settled;
}
