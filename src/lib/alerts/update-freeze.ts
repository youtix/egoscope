// The freeze of a sheet's caveats at the scheduled start of its expected game (ALE-19,
// CL-ALE-07): this file writes `alert_sheets.caveats_frozen_at` and nothing else. It
// recomputes no caveat, since each change of an input recomputed them in its own
// transaction and a change that comes after the start must not enter them; it writes no
// entry of the update journal and emits no fact.
import 'server-only';

import { and, eq } from 'drizzle-orm';

import { alertSheetExpectedGames, alertSheets, games } from '@/lib/db';

import type { Closure } from './late-mark';
import type { AlertSheetExpectedGameRow, AlertSheetRow } from './types';

/** A change of the schedule about to supersede an entry: its game and why it gives way (ALE-23). */
type ScheduleChange = Readonly<{
  gameId: number;
  reason: NonNullable<AlertSheetExpectedGameRow['supersessionReason']>;
}>;

/**
 * The reasons under which the game that gives way was played: the player did not play in it,
 * or the sheet now follows another of its events, as the reason of the schedule says.
 */
const PLAYED_GAME_REASONS: ReadonlySet<ScheduleChange['reason']> = new Set([
  'player_did_not_play',
  'reference_date_moved',
]);

/**
 * Freezes the caveats of the sheet at the start that `query` reads, once it has come: at or
 * before the instant of the run. A sheet already frozen is left as it is, and `query`, which
 * runs only when awaited, never runs. Gives the sheet's row as it then stands.
 */
async function freezeAtStart(
  { tx, sheet, at }: Closure,
  query: PromiseLike<readonly Readonly<{ start: Date | null }>[]>,
): Promise<AlertSheetRow> {
  if (sheet.caveatsFrozenAt !== null) {
    return sheet;
  }
  const [row] = await query;
  const start = row?.start ?? null;
  if (start === null || at.getTime() < start.getTime()) {
    return sheet;
  }
  await tx.update(alertSheets).set({ caveatsFrozenAt: start }).where(eq(alertSheets.id, sheet.id));
  return { ...sheet, caveatsFrozenAt: start };
}

/**
 * Freezes the caveats of an open sheet whose game has started (ALE-19, CL-ALE-07,
 * CL-ALE-20), at the scheduled start that its `current` expected-game entry records, the
 * deemed start of a game whose time is to be determined included (CL-STA-14); nothing is
 * written while that start is ahead or no game is known. `refreshExpectedGames` alone calls
 * it, after it has refreshed the sheet's expected game in the same run, so that a game
 * replaced or moved is seen first. Gives the sheet's row as it then stands.
 */
export async function freezeStartedGame(closure: Closure): Promise<AlertSheetRow> {
  const { tx, sheet } = closure;
  const currentEntry = tx
    .select({ start: alertSheetExpectedGames.scheduledStartAt })
    .from(alertSheetExpectedGames)
    .where(
      and(
        eq(alertSheetExpectedGames.alertSheetId, sheet.id),
        eq(alertSheetExpectedGames.state, 'current'),
      ),
    );
  return freezeAtStart(closure, currentEntry);
}

/**
 * Freezes the caveats of a sheet just before its expected game gives way to another for a
 * change of the schedule (ALE-19, ALE-23, CL-ALE-07): when that game was played, at its
 * scheduled start as its own row gives it, once it has come, so that the result does not
 * depend on when the task ran. Nothing is written for a game postponed, brought forward or
 * canceled: {@link freezeStartedGame} applies to the new game. A change that follows a moved
 * reference date (`onExpectedGameChanged`) freezes nothing and never calls this. Gives the
 * sheet's row as it then stands.
 */
export async function freezeReplacedGame(
  closure: Closure,
  { gameId, reason }: ScheduleChange,
): Promise<AlertSheetRow> {
  const replacedGame = closure.tx
    .select({ start: games.scheduledStartAt })
    .from(games)
    .where(eq(games.id, gameId));
  return PLAYED_GAME_REASONS.has(reason) ? freezeAtStart(closure, replacedGame) : closure.sheet;
}
