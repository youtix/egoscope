import { asc, eq, inArray, or } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { createTestDatabase, games, teamSourceRefs } from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertBoxScores,
  insertLeagueSeason,
  insertPlayer,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { calendarInputs } from './calendar-inputs';

import type { Database } from '@/lib/db';

// The league's 2025-26, in which the second invented player moves from team 2 to team 3
// on 3 November 2025, read once it is over.
const SEASON = '2025-26';
const NOW = toEpochMs(Date.UTC(2026, 8, 1, 12));
// Each team plays the five others twice; teams 2 and 3 meet in two of their games.
const GAMES_OF_TWO_TEAMS = 18;

describe('the inputs of the calendar derivation', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    const restoreClock = installFakeClock(fixedClock(NOW));
    const database = await createTestDatabase();
    db = database.db;
    await insertLeagueSeason(db, SEASON);
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  /** The team that the source names `ref`. */
  async function teamOf(ref: string): Promise<number> {
    const [row] = await db
      .select({ id: teamSourceRefs.teamId })
      .from(teamSourceRefs)
      .where(eq(teamSourceRefs.sourceTeamRef, ref));
    return row?.id ?? 0;
  }

  /** The identifiers of the stored games of `teamIds`, in ascending order. */
  async function gamesOf(teamIds: readonly number[]): Promise<readonly number[]> {
    const rows = await db
      .select({ id: games.id })
      .from(games)
      .where(or(inArray(games.homeTeamId, [...teamIds]), inArray(games.awayTeamId, [...teamIds])))
      .orderBy(asc(games.id));
    return rows.map(({ id }) => id);
  }

  it('[CL-TAX-18] [CL-STA-05] gives a traded player his stints with both teams, his lines and every stored game of those teams, with its day', async () => {
    const player = await insertPlayer(db, { source: 'p02' });
    const written = await insertBoxScores(db, {
      playerId: player.id,
      source: 'p02',
      season: SEASON,
    });
    const [lynx, comets] = [await teamOf('2'), await teamOf('3')];

    const inputs = await calendarInputs(db, player.id);

    expect(inputs.stints.map(({ teamId }) => teamId)).toStrictEqual([lynx, comets]);
    expect(inputs.lines).toHaveLength(written);
    const ids = inputs.games.map(({ id }) => id).toSorted((first, second) => first - second);
    expect(ids).toStrictEqual(await gamesOf([lynx, comets]));
    expect(ids).toHaveLength(GAMES_OF_TWO_TEAMS);
    const [opening] = await db
      .select()
      .from(games)
      .where(or(eq(games.homeTeamId, lynx), eq(games.awayTeamId, lynx)))
      .orderBy(asc(games.scheduledStartAt));
    expect(inputs.games.find(({ id }) => id === opening?.id)).toMatchObject({
      season: SEASON,
      gameDayOn: '2025-10-21',
      scheduledStartAt: opening?.scheduledStartAt.getTime(),
      status: 'final',
    });
  });

  it('[CL-STA-05] gives a player without a box-score line or a team change no stint and no game', async () => {
    const player = await insertPlayer(db, { source: 'p10' });

    await expect(calendarInputs(db, player.id)).resolves.toStrictEqual({
      stints: [],
      lines: [],
      games: [],
    });
  });
});
