import { and, eq, or } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  createTestDatabase,
  followedPlayers,
  games,
  playerTeamChanges,
  teamSourceRefs,
} from '@/lib/db';
import { fakeStatsSource } from '@/lib/stats-source';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertBoxScores,
  insertLeagueSeason,
  insertPlayer,
  leaguePlayerId,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { expectedGame, expectedGames, expectedGameUnknown } from './expected-games';
import { gameLog, nextGame } from './queries';

import type { StoredGame } from './stored-schedule';
import type { Database } from '@/lib/db';
import type { ExpectedGame } from '@/lib/stats-engine';
import type { EpochMs } from '@/lib/time';

// Sunday 8 November 2026, noon in New York: 2026-27 is played up to the 7th, and team 1
// plays next on the 10th, the 13th and the 16th, its last stored games (the league's README).
const NOW = toEpochMs(Date.UTC(2026, 10, 8, 17, 0));
const DECEMBER = toEpochMs(Date.UTC(2026, 11, 1, 0, 0));
const HOUR = 3_600_000;
// Friday 6 November 2026, before team 1's game of the 7th.
const TWO_DAYS_BEFORE = toEpochMs(NOW - 48 * HOUR);
// 10 January 2028, noon in New York: no stored span tells its season.
const UNREAD_SEASON_DAY = toEpochMs(Date.UTC(2028, 0, 10, 17, 0));
// 00:00 US Eastern time on 10 November 2026, the deemed start of a game of that day whose
// time is to be determined (CL-STA-14).
const DEEMED_START = toEpochMs(Date.UTC(2026, 10, 10, 5, 0));
const P01 = leaguePlayerId('p01');
const UNKNOWN_PLAYER = '00000000-0000-4000-8000-000000000000';
// His three reads: his lines, his team history and his teams' games.
const SCHEDULE_STATEMENTS = 3;

/**
 * Notes in `statements`, in order, the text and parameters of every statement that `db`
 * sends from now on, as the query logger of its session receives them.
 */
function recordStatements(db: Database, statements: string[]): void {
  Object.assign(db._.session, {
    logger: {
      logQuery: (query: string, params: readonly unknown[]) => {
        statements.push(`${query} ${JSON.stringify(params)}`);
      },
    },
  });
}

function only<T>(rows: readonly T[]): T {
  const [row] = rows;
  if (row === undefined) {
    throw new Error('the row looked for is missing');
  }
  return row;
}

async function teamOf(db: Database, ref: string): Promise<number> {
  const rows = await db
    .select({ id: teamSourceRefs.teamId })
    .from(teamSourceRefs)
    .where(eq(teamSourceRefs.sourceTeamRef, ref));
  return only(rows).id;
}

/** The identifier of the game that the league's team 1 plays on the US date `day`. */
async function gameOn(db: Database, day: string): Promise<number> {
  const teamId = await teamOf(db, '1');
  const ofTeam = or(eq(games.homeTeamId, teamId), eq(games.awayTeamId, teamId));
  const rows = await db
    .select({ id: games.id })
    .from(games)
    .where(and(eq(games.gameDayOn, day), ofTeam));
  return only(rows).id;
}

/** An expected game as its game id, his team, his participation and his minutes. */
const summary = (expected: ExpectedGame<StoredGame> | null | undefined) =>
  expected === null || expected === undefined
    ? expected
    : [expected.game.id, expected.teamId, expected.participation, expected.minutes];

/** A read's answer "no game scheduled" for `reason`. */
const answer = (reason: string) => ({ ok: true, value: { kind: 'no_game_scheduled', reason } });
/** A refused read. */
const refusal = (error: unknown) => ({ ok: false, error });
/** The same expected value for two reads. */
const twice = <T>(value: T) => [value, value];

describe('the expected game read API', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let team1: number;
  let nov10: number;
  let nov13: number;

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(NOW)));
    const database = await createTestDatabase();
    onTestFinished(database.close);
    ({ db } = database);
    await insertLeagueSeason(db, '2026-27');
    team1 = await teamOf(db, '1');
    await insertPlayer(db, { overrides: { currentTeamId: team1 } });
    await insertBoxScores(db, { playerId: P01, source: 'p01', season: '2026-27' });
    nov10 = await gameOn(db, '2026-11-10');
    nov13 = await gameOn(db, '2026-11-13');
  }, DATABASE_TEST_TIMEOUT_MS);

  /** Makes the game `id` final, with the lines of both teams published or not, none his. */
  async function finalWithout(id: number, areLinesPublished: boolean) {
    await db
      .update(games)
      .set({
        status: 'final',
        homeScore: 101,
        awayScore: 99,
        homeLinesPublished: areLinesPublished,
        awayLinesPublished: areLinesPublished,
      })
      .where(eq(games.id, id));
  }

  it('[SUI-03] [ALE-15] gives the first game of his teams strictly after an instant, or none', async () => {
    const nov7 = await gameOn(db, '2026-11-07');
    const game = only(await db.select().from(games).where(eq(games.id, nov7)));
    const start = game.scheduledStartAt.getTime();
    const before = await expectedGame(db, P01, toEpochMs(start - 1));
    const atStart = await expectedGame(db, P01, toEpochMs(start));
    expect(before?.game.id).toBe(game.id);
    expect(atStart?.game.gameDayOn).toBe('2026-11-10');
    await expect(expectedGame(db, P01, DECEMBER)).resolves.toBeNull();
    expect(summary(before)).toStrictEqual([game.id, team1, 'played', 22.05]);
    expect(summary(atStart)).toStrictEqual([nov10, team1, null, null]);
  });

  it('[SUI-18] [ALE-23] [CL-IMP-17] passes over a final game he did not play, which the first entry of his game log keeps', async () => {
    await finalWithout(nov10, true);
    const [first] = await gameLog(db, P01, NOW);
    expect(summary(first)).toStrictEqual([nov10, team1, 'not_played', null]);
    expect(summary(await expectedGame(db, P01, NOW))).toStrictEqual([nov13, team1, null, null]);
  });

  it('[SUI-18] [CL-STA-17] passes over a postponed game', async () => {
    await db.update(games).set({ status: 'postponed' }).where(eq(games.id, nov10));
    expect(summary(await expectedGame(db, P01, NOW))).toStrictEqual([nov13, team1, null, null]);
  });

  it('[SUI-18] [ALE-23] keeps a final game whose lines are not published, his participation unknown', async () => {
    await finalWithout(nov10, false);
    expect(summary(await expectedGame(db, P01, NOW))).toStrictEqual([
      nov10,
      team1,
      'unknown',
      null,
    ]);
  });

  it('[SUI-03] [STA-31] [CL-STA-14] gives a game whose time is to be determined with the mark and its deemed start', async () => {
    await db
      .update(games)
      .set({ isStartTimeTbd: true, scheduledStartAt: new Date(DEEMED_START) })
      .where(eq(games.id, nov10));
    const expected = await expectedGame(db, P01, NOW);
    expect(expected?.game).toMatchObject({
      id: nov10,
      scheduledStartAt: DEEMED_START,
      isStartTimeTbd: true,
      gameDayOn: '2026-11-10',
    });
  });

  it('[SUI-03] gives, for four instants at once, the answers of four single reads', async () => {
    await finalWithout(nov10, true);
    const nov7 = await gameOn(db, '2026-11-07');
    const instants = [NOW, TWO_DAYS_BEFORE, DECEMBER, NOW];
    const batched = await expectedGames(db, P01, instants);
    const singles = await Promise.all(instants.map(async (at) => expectedGame(db, P01, at)));
    expect(instants.map((at) => batched.get(at))).toStrictEqual(singles);
    expect([...batched].map(([at, expected]) => [at, summary(expected)])).toStrictEqual([
      [NOW, [nov13, team1, null, null]],
      [TWO_DAYS_BEFORE, [nov7, team1, 'played', 22.05]],
      [DECEMBER, null],
    ]);
  });

  it('[SUI-03] sends no statement for no instant, and as many for four instants as for one', async () => {
    const statements: string[] = [];
    recordStatements(db, statements);
    await expect(expectedGames(db, P01, [])).resolves.toStrictEqual(new Map());
    expect(statements).toStrictEqual([]);
    await expectedGames(db, P01, [NOW]);
    expect(statements).toHaveLength(SCHEDULE_STATEMENTS);
    statements.length = 0;
    await expectedGames(db, P01, [NOW, DECEMBER, toEpochMs(NOW - HOUR), NOW]);
    expect(statements).toHaveLength(SCHEDULE_STATEMENTS);
    // The games read keeps his teams' games after the earliest instant, an hour before now.
    expect(statements.at(-1)).toMatch(
      /where \("games"\."scheduled_start_at" > \$1 and \("games"\."home_team_id" in \(\$2\) or "games"\."away_team_id" in \(\$3\)\)\) \["2026-11-08T16:00:00\.000Z",\d+,\d+\]$/,
    );
  });

  it('[SUI-03] [CL-STA-05] follows an entered team change', async () => {
    const team3 = await teamOf(db, '3');
    await db.insert(playerTeamChanges).values({
      playerId: P01,
      changedAt: new Date(NOW),
      previousTeamId: team1,
      newTeamId: team3,
      origin: 'entered',
    });
    const expected = await expectedGame(db, P01, NOW);
    expect(expected?.teamId).toBe(team3);
  });

  it('[STA-26] [CL-BKT-23] gives, when none is known, the answer of his next game: the schedule not published, a player without a team, a refused read', async () => {
    /** The answer when none is known, and that of his next game, for `playerId` at `at`. */
    const bothAt = async (playerId: string, at: EpochMs) => [
      await expectedGameUnknown(db, playerId, at),
      await nextGame(db, playerId, at),
    ];
    const notPublished = await bothAt(P01, DECEMBER);
    const unknownPlayer = await bothAt(UNKNOWN_PLAYER, NOW);
    const unread = await bothAt(P01, UNREAD_SEASON_DAY);
    await db
      .update(followedPlayers)
      .set({ currentTeamId: null })
      .where(eq(followedPlayers.id, P01));
    const withoutTeam = await bothAt(P01, NOW);
    expect({ notPublished, withoutTeam, unknownPlayer, unread }).toStrictEqual({
      notPublished: twice(answer('schedule_not_published')),
      withoutTeam: twice(answer('player_without_team')),
      unknownPlayer: twice(refusal({ kind: 'player_not_found' })),
      unread: twice(refusal({ kind: 'schedule_not_read', candidates: ['2027-28', '2028-29'] })),
    });
  });

  it('[CL-STA-05] [CL-BKT-23] answers "player without a team" when his current team has a next game that his membership does not give him', async () => {
    await db.insert(playerTeamChanges).values({
      playerId: P01,
      changedAt: new Date(NOW),
      previousTeamId: team1,
      newTeamId: null,
      origin: 'entered',
    });
    await expect(expectedGame(db, P01, NOW)).resolves.toBeNull();
    await expect(nextGame(db, P01, NOW)).resolves.toMatchObject({
      ok: true,
      value: { kind: 'game', gameId: nov10 },
    });
    await expect(expectedGameUnknown(db, P01, NOW)).resolves.toStrictEqual({
      ok: true,
      value: { kind: 'no_game_scheduled', reason: 'player_without_team' },
    });
  });

  it('[STA-43] reads stored data only: the statistics source gets no call', async () => {
    // No read takes a port, and nothing in this module imports one: this test states the
    // contract, so that a read given a port later is caught, rather than guarding a call today.
    const source = fakeStatsSource();
    const operations = [
      'checkHealth',
      'getPublication',
      'getSeasonGames',
      'getSeasonBoxScores',
      'getSeasonPlayers',
      'getPlayerRecords',
    ] as const;
    const spies = operations.map((operation) => vi.spyOn(source, operation));
    await Promise.all([
      expectedGame(db, P01, NOW),
      expectedGames(db, P01, [NOW, DECEMBER]),
      expectedGameUnknown(db, P01, NOW),
    ]);
    for (const spy of spies) {
      expect(spy).not.toHaveBeenCalled();
    }
  });
});
