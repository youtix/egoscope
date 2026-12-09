// The creation of the tracked cases (module map, section 2.5): the extension of a case of
// origin tracked with the first version of its forecast, created in the transaction that
// creates the case or later by reconciliation (SUI-01 to SUI-05, CL-SUI-14). The owner's
// decisions on a tracked case are recorded by `decisions.ts`.
import { and, eq, isNull, max } from 'drizzle-orm';

import { cases, events, forecastVersions, games, taskRuns, trackedCases } from '@/lib/db';
import { expectedGame } from '@/lib/games';
import { getParam } from '@/lib/params';
import { err, ok } from '@/lib/result';
import { profileValueVersionsUntil } from '@/lib/sensitivity';
import { forecastAt } from '@/lib/stats-engine';
import { toEpochMs } from '@/lib/time';
import { wakeAt } from '@/lib/wake-plan';

import type { NewForecastVersionRow } from './types';
import type { Database, Transaction } from '@/lib/db';
import type { Result } from '@/lib/result';
import type { Forecast } from '@/lib/stats-engine';
import type { EpochMs } from '@/lib/time';
import type { TaskKey } from '@/lib/wake-plan';
import type { SQL } from 'drizzle-orm';

const HOUR_MS = 3_600_000;
// The task that measures a tracked case once its game's statistics are available (CL-TRV-08).
const GAME_TRACKING = 'game-tracking' satisfies TaskKey;

/** A game a tracked case expects, by its identifier and its last known scheduled start (SUI-03, CL-SUI-13). */
export type ExpectedGameStart = Readonly<{ gameId: number; scheduledStartAt: EpochMs }>;

/**
 * A tracked case (SUI-01, SUI-03): its extension, its core case, the core case's creation
 * instant, which never changes, and its expected game, null while none is known.
 */
export type TrackedCaseCreated = Readonly<{
  trackedCaseId: number;
  caseId: number;
  createdAt: EpochMs;
  expectedGame: ExpectedGameStart | null;
}>;

/** Why a case gets no tracked case: it is gone, or it is historical, which it stays (SUI-05). */
export type TrackedCaseRefusal =
  Readonly<{ kind: 'no_longer_exists' }> | Readonly<{ kind: 'historical_case' }>;

/** The instant that a timestamp column holds. */
const instant = (at: Date): EpochMs => toEpochMs(at.getTime());

/** The value of a row that a statement returns, which a missing row makes a bug. */
function present<T>(value: T | undefined, what: string): T {
  if (value === undefined) {
    throw new Error(`The tracking service found no ${what}.`);
  }
  return value;
}

/** The core cases that `condition` selects, each with its extension's identifier, null without one. */
async function casesToTrack(tx: Transaction, condition: SQL | undefined) {
  return tx
    .select({
      id: cases.id,
      playerId: cases.playerId,
      eventTypeId: cases.eventTypeId,
      origin: cases.origin,
      createdAt: cases.createdAt,
      referenceInstantAt: cases.referenceInstantAt,
      trackedCaseId: trackedCases.id,
    })
    .from(cases)
    .leftJoin(trackedCases, eq(trackedCases.caseId, cases.id))
    .where(condition);
}

type CaseToTrack = Awaited<ReturnType<typeof casesToTrack>>[number];

/** The game that the calendar-derived event of case `caseId` was derived from, null for a case without one (CL-SUI-14). */
async function derivedGameOf(tx: Transaction, caseId: number): Promise<ExpectedGameStart | null> {
  const [derived] = await tx
    .select({ gameId: games.id, scheduledStartAt: games.scheduledStartAt })
    .from(events)
    .innerJoin(games, eq(games.id, events.derivedGameId))
    .where(eq(events.caseId, caseId));
  return derived === undefined
    ? null
    : { gameId: derived.gameId, scheduledStartAt: instant(derived.scheduledStartAt) };
}

/**
 * The case's expected game (SUI-03, CL-SUI-12, CL-SUI-14): a calendar-derived case's derived
 * game, otherwise the first game of the player's teams after the case's reference instant.
 */
async function expectedGameOf(
  tx: Transaction,
  stored: CaseToTrack,
): Promise<ExpectedGameStart | null> {
  const derived = await derivedGameOf(tx, stored.id);
  if (derived !== null || stored.referenceInstantAt === null) {
    return derived;
  }
  const expected = await expectedGame(tx, stored.playerId, instant(stored.referenceInstantAt));
  return expected === null
    ? null
    : { gameId: expected.game.id, scheduledStartAt: toEpochMs(expected.game.scheduledStartAt) };
}

/** The forecast in force at `at` from the historical-only profile of the pair and trend of the type (SUI-08, SUI-11). */
async function forecastOf(tx: Transaction, stored: CaseToTrack, at: EpochMs) {
  const { playerId, eventTypeId } = stored;
  const pairVersions = await profileValueVersionsUntil(tx, { playerId, eventTypeId }, at);
  const trendVersions = await profileValueVersionsUntil(tx, { eventTypeId }, at);
  return forecastAt({ pairVersions, trendVersions }, at);
}

/** The forecast version row of `forecast`, effective at `at`: source `none` without one (SUI-08, SUI-09). */
export function versionRow(
  trackedCaseId: number,
  at: EpochMs,
  forecast: Forecast | null,
): NewForecastVersionRow {
  const effectiveAt = new Date(at);
  if (forecast === null) {
    return { trackedCaseId, effectiveAt, source: 'none' };
  }
  const { source, level, direction, announcedMeanGap, caseCount, profileConfidence } = forecast;
  return {
    trackedCaseId,
    effectiveAt,
    source,
    level,
    direction,
    announcedMeanGap,
    caseCount,
    profileConfidence,
  };
}

/** When `game-tracking` last started, null before its first run (CL-TRV-08). */
export async function lastGameTrackingStart(db: Database | Transaction): Promise<EpochMs | null> {
  const [row] = await db
    .select({ at: max(taskRuns.startedAt) })
    .from(taskRuns)
    .where(eq(taskRuns.taskKey, GAME_TRACKING));
  const at = row?.at ?? null;
  return at === null ? null : instant(at);
}

/**
 * The expected availability of a game's statistics: its scheduled start plus the delay of the
 * daily statistics update, in hours (STA-32, CL-TRV-08).
 */
export function statisticsDueAt(scheduledStartAt: EpochMs, delayHours: number): EpochMs {
  return toEpochMs(scheduledStartAt + delayHours * HOUR_MS);
}

/**
 * Pulls the wake plan to the expected availability of the game's statistics, its scheduled
 * start plus the delay of STA-32, when that comes after the last run of `game-tracking`
 * (CL-TRV-08, ADR 0025); inside a pass, `wakeAt` writes nothing.
 */
async function wakeForStatistics(tx: Transaction, game: ExpectedGameStart | null): Promise<void> {
  if (game === null) {
    return;
  }
  const delayHours = await getParam(tx, 'games.dailyUpdateDelayHours');
  const dueAt = statisticsDueAt(game.scheduledStartAt, delayHours);
  const lastStart = await lastGameTrackingStart(tx);
  if (lastStart === null || lastStart < dueAt) {
    await wakeAt(dueAt, GAME_TRACKING);
  }
}

/** Writes the extension of `stored` and version 1 of its forecast, at its creation instant (SUI-01, SUI-08, SUI-09). */
async function insertExtension(tx: Transaction, stored: CaseToTrack, createdAt: EpochMs) {
  const [row] = await tx
    .insert(trackedCases)
    .values({ caseId: stored.id })
    .returning({ id: trackedCases.id });
  const trackedCaseId = present(row, 'tracked case written').id;
  const forecast = await forecastOf(tx, stored, createdAt);
  await tx.insert(forecastVersions).values(versionRow(trackedCaseId, createdAt, forecast));
  return trackedCaseId;
}

/** The tracked case of `stored`, a case of origin tracked: its extension as it is, or written now, which pulls the wake plan. */
async function track(tx: Transaction, stored: CaseToTrack): Promise<TrackedCaseCreated> {
  const createdAt = instant(stored.createdAt);
  const game = await expectedGameOf(tx, stored);
  const created = { caseId: stored.id, createdAt, expectedGame: game };
  if (stored.trackedCaseId !== null) {
    return { ...created, trackedCaseId: stored.trackedCaseId };
  }
  const trackedCaseId = await insertExtension(tx, stored, createdAt);
  await wakeForStatistics(tx, game);
  return { ...created, trackedCaseId };
}

/**
 * Adds, in the caller's transaction, the extension of case `caseId`, of origin tracked,
 * awaiting its game (SUI-01, SUI-02, SUI-04, SUI-05, CL-SUI-14): a detected event's case,
 * with or without a backtest, or an upcoming calendar-derived one. The case keeps the
 * core's creation instant, which never changes, and its first forecast version is the
 * forecast in force at that instant from the historical-only profile and trend (SUI-08,
 * SUI-09); the wake plan is pulled to the expected availability of its game's statistics
 * (CL-TRV-08). A case that already has one, which a later event joined, keeps it untouched;
 * a historical case is refused and stays historical.
 */
export async function createTrackedCase(
  tx: Transaction,
  caseId: number,
): Promise<Result<TrackedCaseCreated, TrackedCaseRefusal>> {
  const [stored] = await casesToTrack(tx, eq(cases.id, caseId));
  if (stored === undefined) {
    return err({ kind: 'no_longer_exists' });
  }
  if (stored.origin !== 'tracked') {
    return err({ kind: 'historical_case' });
  }
  return ok(await track(tx, stored));
}

/**
 * Creates, in the caller's transaction, the missing extension of every case of origin
 * tracked (SUI-01, CL-SUI-14): the only path of an upcoming
 * calendar-derived case, each with version 1 of its forecast at its creation instant, as
 * an immediate `createTrackedCase` would have written it. Gives the tracked cases created.
 */
export async function ensureTrackedCases(tx: Transaction): Promise<readonly TrackedCaseCreated[]> {
  const missing = await casesToTrack(tx, and(eq(cases.origin, 'tracked'), isNull(trackedCases.id)));
  const created: TrackedCaseCreated[] = [];
  for (const stored of missing) {
    created.push(await track(tx, stored));
  }
  return created;
}
