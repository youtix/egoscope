// The tracked cases still waiting for their measured game, as the value versions of the
// historical-only view read them (CL-SEN-18, CL-SUI-03; sensitivity-and-profiles.md section
// 1.5): the replacement that follows a withdrawal dates its one version from them, and the
// daily purge keeps what they need. Internal to the module.
import 'server-only';

import { and, eq } from 'drizzle-orm';

import { cases, games } from '@/lib/db';
import { expectedGame } from '@/lib/games';
import { toEpochMs } from '@/lib/time';

import type { TrackedCaseTiming } from './profile-rows';
import type { Database, Transaction } from '@/lib/db';
import type { EpochMs } from '@/lib/time';

/** Whose tracked cases are read: a player's, a type's, or every one. */
export type TimingFilter =
  Readonly<{ playerId: string }> | Readonly<{ eventTypeId: string }> | Readonly<{ every: true }>;

/** The condition of `filter` on the cases. */
function filterOf(filter: TimingFilter) {
  if ('playerId' in filter) {
    return eq(cases.playerId, filter.playerId);
  }
  return 'eventTypeId' in filter ? eq(cases.eventTypeId, filter.eventTypeId) : undefined;
}

/** A waiting tracked case as stored, with the scheduled start of its measured game, if any. */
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
 * The tracked cases of `filter` that still await their measured game, each with its player,
 * type and creation, and the scheduled start of its measured game, else of its expected
 * game while no measured game is established, null while no game is known (CL-SEN-18,
 * CL-SUI-03).
 */
export async function trackedCaseTimings(
  db: Database | Transaction,
  filter: TimingFilter,
): Promise<readonly TrackedCaseTiming[]> {
  const rows = await db
    .select({
      playerId: cases.playerId,
      eventTypeId: cases.eventTypeId,
      createdAt: cases.createdAt,
      referenceInstantAt: cases.referenceInstantAt,
      measuredStartAt: games.scheduledStartAt,
    })
    .from(cases)
    .leftJoin(games, eq(games.id, cases.measuredGameId))
    .where(and(eq(cases.origin, 'tracked'), eq(cases.status, 'awaiting_game'), filterOf(filter)));
  const timings: TrackedCaseTiming[] = [];
  for (const row of rows) {
    timings.push({
      playerId: row.playerId,
      eventTypeId: row.eventTypeId,
      createdAt: toEpochMs(row.createdAt.getTime()),
      gameStartAt: await gameStartOf(db, row),
    });
  }
  return timings;
}

/**
 * Whether a tracked case still waits at `at` (CL-SEN-18, CL-SUI-03): its game, measured or
 * expected, has not started, or none is known.
 */
export function isWaiting(timing: TrackedCaseTiming, at: EpochMs): boolean {
  return timing.gameStartAt === null || at < timing.gameStartAt;
}
