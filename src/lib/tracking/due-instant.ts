// When `game-tracking` is next due on its own (module map, section 4): at the expected
// availability of the statistics of an awaiting tracked case's game, later than its last start
// (CL-TRV-08, STA-32, ADR 0025). Apart from forecasts.ts only to keep each file within the size
// limits.

import { and, eq } from 'drizzle-orm';

import { cases } from '@/lib/db';
import { getParam } from '@/lib/params';
import { toEpochMs } from '@/lib/time';

import { lastGameTrackingStart, statisticsDueAt } from './create';
import { gamesOfCases } from './expected-games';
import { startOf } from './forecasts';

import type { Database } from '@/lib/db';
import type { EpochMs } from '@/lib/time';

/**
 * Gives when `game-tracking` is next due outside its chain after `statistics-update`,
 * `statistics-fetch`, `calendar-derivation` and `recalculation` (CL-TRV-08, STA-32, ADR 0025):
 * the earliest expected availability of the statistics of an awaiting tracked case's game, its
 * measured game's last known scheduled start, else its expected game's, plus the delay of the
 * daily update, that comes strictly after the last start of `game-tracking`, so that an instant
 * already processed is never due again. A case that waits for the owner counts like any other.
 * Null when no tracked case awaits a known game due after that start.
 */
export async function nextDueAt(db: Database): Promise<EpochMs | null> {
  const awaiting = await db
    .select({ caseId: cases.id, playerId: cases.playerId, measuredGameId: cases.measuredGameId })
    .from(cases)
    .where(and(eq(cases.origin, 'tracked'), eq(cases.status, 'awaiting_game')));
  const games = await gamesOfCases(db, awaiting);
  const delayHours = await getParam(db, 'games.dailyUpdateDelayHours');
  const lastStart = await lastGameTrackingStart(db);
  const due = [...games.values()]
    .map((caseGames) => startOf(caseGames))
    .filter((startAt) => startAt !== null)
    .map((startAt) => statisticsDueAt(startAt, delayHours))
    .filter((dueAt) => lastStart === null || lastStart < dueAt);
  return due.length === 0 ? null : toEpochMs(Math.min(...due));
}
