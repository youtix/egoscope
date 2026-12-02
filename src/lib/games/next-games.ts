// The next game of many players at once (STA-26, JOU-28): the read that the list of
// followed players makes for the players of its page, in as many queries as for one.
import 'server-only';

import { eq, inArray } from 'drizzle-orm';

import { followedPlayers, playerIndicators } from '@/lib/db';
import { err, ok } from '@/lib/result';
import { nextGameOf, seasonOfDate } from '@/lib/stats-engine';
import { gameDay } from '@/lib/time';

import { seasonSpans } from './queries';
import { gamesOf, scheduleOf, seasonFrom } from './stored-schedule';

import type { ReadRefusal } from './queries';
import type { Reader } from './stored-schedule';
import type { Result } from '@/lib/result';
import type { NextGame, NoGameScheduled, PlayerId, SeasonSpan } from '@/lib/stats-engine';
import type { EpochMs, IsoDate } from '@/lib/time';

// What the next game reads of a player that is not followed: no team, so no game.
const NOT_FOLLOWED = { teamId: null, lastGamePlayedOn: null } as const;

/** Why no next game can be read: the stored spans cannot tell the season of the day (CL-STA-28). */
export type ScheduleNotRead = Extract<ReadRefusal, Readonly<{ kind: 'schedule_not_read' }>>;

/**
 * The season in progress on `todayOn` or, between seasons, the one that ended last
 * (CL-STA-21), once the spans tell the season of that day (CL-STA-28), as `nextGame` reads it.
 */
function currentSeasonOf(
  spans: readonly SeasonSpan[],
  todayOn: IsoDate,
): Result<string, ScheduleNotRead> {
  const today = seasonOfDate(todayOn, spans);
  if (!today.ok) {
    return err({ kind: 'schedule_not_read', candidates: today.error.candidates });
  }
  const hasBegun = spans.some(
    ({ season, firstGameOn }) => season === today.season && firstGameOn <= todayOn,
  );
  return ok(hasBegun ? today.season : seasonFrom(today.season, -1));
}

/**
 * The players given, each with his next game at `at` (STA-26, STA-28, CL-STA-20, JOU-28):
 * what `nextGame` gives him, read from one reading of the stored schedule for all of them,
 * so that the number of queries does not grow with the players; a player that is not
 * followed has no team. Refused when the spans cannot tell the season of the day of `at`.
 */
export async function withNextGame<P extends Readonly<{ id: PlayerId }>>(
  db: Reader,
  players: readonly P[],
  at: EpochMs,
): Promise<
  Result<readonly (P & Readonly<{ nextGame: NextGame | NoGameScheduled }>)[], ScheduleNotRead>
> {
  const rows = await db
    .select({
      id: followedPlayers.id,
      teamId: followedPlayers.currentTeamId,
      lastGamePlayedOn: playerIndicators.lastGamePlayedOn,
    })
    .from(followedPlayers)
    .leftJoin(playerIndicators, eq(playerIndicators.playerId, followedPlayers.id))
    .where(
      inArray(
        followedPlayers.id,
        players.map(({ id }) => id),
      ),
    );
  const current = currentSeasonOf(await seasonSpans(db), gameDay(at));
  if (!current.ok) {
    return current;
  }
  const schedule = {
    season: await scheduleOf(db, current.value),
    nextSeasonGames: await gamesOf(db, [seasonFrom(current.value, 1)]),
  };
  const known = new Map(rows.map(({ id, ...player }) => [id, player]));
  return ok(
    players.map((player) => ({
      ...player,
      nextGame: nextGameOf(known.get(player.id) ?? NOT_FOLLOWED, schedule, at),
    })),
  );
}
