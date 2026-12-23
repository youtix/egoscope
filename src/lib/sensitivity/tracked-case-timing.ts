// The tracked cases still waiting for their measured game, as the value versions of the
// historical-only view read them (CL-SEN-18, CL-SUI-03; sensitivity-and-profiles.md section
// 1.5): the replacement that follows a withdrawal dates its one version from them, and the
// daily purge keeps what they need, and what those whose measured game is established need
// until their forecast is settled. Internal to the module, but for the rule of an established
// measured game, which the forecast refresh of tracking reads too.
import 'server-only';

import { and, eq, inArray, isNull, or } from 'drizzle-orm';

import { cases, games, trackedCases } from '@/lib/db';
import { expectedGame } from '@/lib/games';
import { toEpochMs } from '@/lib/time';

import type { CaseStatusReason } from './calculation-values';
import type { CaseStatus } from './case-queries';
import type { TrackedCaseTiming } from './profile-rows';
import type { Database, Transaction } from '@/lib/db';
import type { EpochMs } from '@/lib/time';
import type { SQL } from 'drizzle-orm';

/** Whose tracked cases are read: a player's or a type's. */
export type TimingFilter = Readonly<{ playerId: string }> | Readonly<{ eventTypeId: string }>;

/**
 * A tracked case as the daily purge reads it: its timing, and whether its forecast is settled,
 * frozen, late or none (`tracked_cases.forecast_state` set).
 */
export type HoldingTiming = TrackedCaseTiming & Readonly<{ isForecastSettled: boolean }>;

// The states of a case whose measured game file 08 has established, a final game that he
// played (CL-SEN-05 steps 6 to 10): measured or excluded, or held at that game's baseline or
// box score. "Statistics pending" is left out: the walk also stops there at a game not yet
// final; so are a game of unknown participation without box score and a derived game that he
// missed.
const ESTABLISHED_STATUSES: ReadonlySet<CaseStatus> = new Set(['measured', 'excluded']);
const ESTABLISHED_REASONS: ReadonlySet<CaseStatusReason> = new Set([
  'baseline_building',
  'insufficient_baseline',
  'box_score_incomplete',
  'box_score_suspect',
]);

/**
 * Whether file 08 has established the measured game of a case, a final game that he played
 * (SUI-09, SUI-18, CL-SUI-03, CL-SEN-05): the game against whose scheduled start its tracked
 * forecast is frozen.
 */
export function isMeasuredGameEstablished({
  status,
  statusReason,
}: Readonly<{ status: CaseStatus; statusReason: CaseStatusReason | null }>): boolean {
  return (
    ESTABLISHED_STATUSES.has(status) ||
    (statusReason !== null && ESTABLISHED_REASONS.has(statusReason))
  );
}

/** The condition of `filter` on the cases. */
function filterOf(filter: TimingFilter) {
  return 'playerId' in filter
    ? eq(cases.playerId, filter.playerId)
    : eq(cases.eventTypeId, filter.eventTypeId);
}

/** A tracked case as stored, with the scheduled start of its measured game, if any. */
type WaitingRow = Readonly<{
  playerId: string;
  referenceInstantAt: Date | null;
  measuredStartAt: Date | null;
}>;

/**
 * The scheduled start of the case's measured game, else of its expected game, the first
 * game of his teams after its reference instant (STA-27), null while none is known, as for
 * a case known in advance with no game yet.
 */
async function gameStartOf(db: Database | Transaction, row: WaitingRow): Promise<EpochMs | null> {
  if (row.measuredStartAt !== null) {
    return toEpochMs(row.measuredStartAt.getTime());
  }
  if (row.referenceInstantAt === null) {
    return null;
  }
  const after = toEpochMs(row.referenceInstantAt.getTime());
  const expected = await expectedGame(db, row.playerId, after);
  return expected === null ? null : toEpochMs(expected.game.scheduledStartAt);
}

/**
 * The tracked cases that meet `condition`, each with its player, type and creation, the start
 * of its game and whether its forecast is settled, a case without its tracking row counting as
 * not settled.
 */
async function timingsWhere(
  db: Database | Transaction,
  condition: SQL | undefined,
): Promise<readonly HoldingTiming[]> {
  const rows = await db
    .select({
      playerId: cases.playerId,
      eventTypeId: cases.eventTypeId,
      createdAt: cases.createdAt,
      referenceInstantAt: cases.referenceInstantAt,
      measuredStartAt: games.scheduledStartAt,
      forecastState: trackedCases.forecastState,
    })
    .from(cases)
    .leftJoin(games, eq(games.id, cases.measuredGameId))
    .leftJoin(trackedCases, eq(trackedCases.caseId, cases.id))
    .where(and(eq(cases.origin, 'tracked'), condition));
  const timings: HoldingTiming[] = [];
  for (const row of rows) {
    timings.push({
      playerId: row.playerId,
      eventTypeId: row.eventTypeId,
      createdAt: toEpochMs(row.createdAt.getTime()),
      gameStartAt: await gameStartOf(db, row),
      isForecastSettled: row.forecastState !== null,
    });
  }
  return timings;
}

/**
 * The tracked cases of `filter` that still await their measured game, each with its player,
 * type and creation, and the scheduled start of its measured game, else of its expected
 * game while no measured game is established, null while no game is known (CL-SEN-18,
 * CL-SUI-03).
 */
export async function trackedCaseTimings(
  db: Database | Transaction,
  filter: TimingFilter,
): Promise<readonly TrackedCaseTiming[]> {
  const timings = await timingsWhere(db, and(eq(cases.status, 'awaiting_game'), filterOf(filter)));
  // The replacement reads the timing alone.
  return timings.map(({ playerId, eventTypeId, createdAt, gameStartAt }) => ({
    playerId,
    eventTypeId,
    createdAt,
    gameStartAt,
  }));
}

/**
 * The tracked cases whose versions the daily purge may have to keep (CL-SEN-18, SUI-09,
 * CL-SUI-03; sensitivity-and-profiles.md section 1.5 as the coordinator ruling of 22 December
 * reads it): those whose forecast the refresh of tracking still follows, which await their
 * measured game or have it established with their forecast not settled yet, each timed as
 * `trackedCaseTimings` times it and with whether its forecast is settled. A case that left
 * `awaiting_game` without an established game is followed no more, and needs nothing.
 */
export async function holdingTimings(
  db: Database | Transaction,
): Promise<readonly HoldingTiming[]> {
  const established = or(
    inArray(cases.status, [...ESTABLISHED_STATUSES]),
    inArray(cases.statusReason, [...ESTABLISHED_REASONS]),
  );
  const unsettled = and(isNull(trackedCases.forecastState), established);
  return timingsWhere(db, or(eq(cases.status, 'awaiting_game'), unsettled));
}

/**
 * Whether a tracked case still waits at `at` (CL-SEN-18, CL-SUI-03): its game, measured or
 * expected, has not started, or none is known.
 */
export function isWaiting(timing: TrackedCaseTiming, at: EpochMs): boolean {
  return timing.gameStartAt === null || at < timing.gameStartAt;
}
