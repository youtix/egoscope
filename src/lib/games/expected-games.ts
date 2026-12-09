// The expected game of a followed player after an instant, the one game that the tracked
// case (SUI-03, SUI-18), the alert sheet (ALE-15, ALE-23), the deadline of a backtest request
// (CL-BKT-23) and the late-detection mark (CL-DET-16) show: expectedGameOf over the stored
// games of his teams, read at each call and never copied (STA-28), and the answer "no game
// scheduled" of STA-26 when none is known.
import 'server-only';

import { ok } from '@/lib/result';
import { expectedGameOf } from '@/lib/stats-engine';
import { toEpochMs } from '@/lib/time';

import { nextGame } from './queries';
import { teamScheduleAfter } from './stored-schedule';

import type { ReadRefusal } from './queries';
import type { Reader, StoredGame } from './stored-schedule';
import type { Result } from '@/lib/result';
import type { ExpectedGame, NoGameScheduled, PlayerId } from '@/lib/stats-engine';
import type { EpochMs } from '@/lib/time';

/**
 * His expected game after each instant of `afters`, by instant (SUI-03, SUI-18, ALE-15,
 * ALE-23, CL-BKT-23, CL-DET-16, CL-STA-05, CL-STA-14, CL-STA-17): the first official game of
 * his team that starts strictly after the instant, the deemed start of a game whose time is
 * to be determined (STA-31), and that is neither postponed or canceled nor final without
 * him; null while none is stored. One read of his membership and of his teams' games after
 * the earliest instant serves every instant, so that many instants cost the statements of
 * one; no instant costs none.
 */
export async function expectedGames(
  db: Reader,
  playerId: PlayerId,
  afters: readonly EpochMs[],
): Promise<ReadonlyMap<EpochMs, ExpectedGame<StoredGame> | null>> {
  if (afters.length === 0) {
    return new Map();
  }
  const schedule = await teamScheduleAfter(db, playerId, toEpochMs(Math.min(...afters)));
  return new Map(
    afters.map((after) => [after, expectedGameOf(schedule.player, schedule.games, after)]),
  );
}

/**
 * His expected game after `after` (SUI-03, SUI-18, ALE-15, ALE-23, CL-BKT-23, CL-DET-16): the
 * answer of expectedGames for that one instant, read at each call; null while none is stored.
 */
export async function expectedGame(
  db: Reader,
  playerId: PlayerId,
  after: EpochMs,
): Promise<ExpectedGame<StoredGame> | null> {
  const found = await expectedGames(db, playerId, [after]);
  return found.get(after) ?? null;
}

/**
 * What is shown when no expected game is known (STA-26, CL-BKT-23, CL-STA-05): the answer
 * "no game scheduled" of his next game at the read instant `at`, with its reason. When his
 * current team still has a game to play, that game is not his under his membership, whose
 * team games count as for a player without a team (CL-STA-05): the reason is then "player
 * without a team". Refused as nextGame refuses: an unknown player, or the season of the day
 * of `at` not read.
 */
export async function expectedGameUnknown(
  db: Reader,
  playerId: PlayerId,
  at: EpochMs,
): Promise<Result<NoGameScheduled, ReadRefusal>> {
  const next = await nextGame(db, playerId, at);
  if (!next.ok) {
    return next;
  }
  return ok(
    next.value.kind === 'no_game_scheduled'
      ? next.value
      : { kind: 'no_game_scheduled', reason: 'player_without_team' },
  );
}
