import { and, eq, ne } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { createTestDatabase, games, playerTeamChanges, teamSourceRefs } from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertBoxScores,
  insertLeagueSeason,
  insertPlayer,
  leaguePlayerId,
  teamOneGameOn,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { eventExpectedGame } from './produce-expected-game';
import { expectedGameChange } from './update-game-reason';

import type { EventExpectedGame } from './produce-expected-game';
import type { ExpectedGameChange, ExpectedGameComparison } from './update-game-reason';
import type { Database } from '@/lib/db';
import type { EpochMs } from '@/lib/time';

/** The instant of `hour`:`minute`, US Eastern standard time, on `day` November 2026. */
const november = (day: number, hour: number, minute = 0) =>
  toEpochMs(Date.UTC(2026, 10, day, hour + 5, minute));

// Sunday 8 November 2026, noon in New York: 2026-27 is played up to the 7th, and team 1
// plays next on the 10th and the 13th.
const NOW = november(8, 12);
const P01 = leaguePlayerId('p01');
// The event that gives the game expected now, the second of a sheet of two events.
const EVENT_ID = 42;
const UNKNOWN = {
  state: 'unknown',
  unknownReason: 'schedule_not_published',
} as const satisfies EventExpectedGame;
const FINAL = { status: 'final', homeScore: 101, awayScore: 99 } as const;
// Final with the lines of both teams published, and none of that player.
const FINAL_WITHOUT_PLAYER = { ...FINAL, homeLinesPublished: true, awayLinesPublished: true };

/** The game that `expected` holds, so that a test proves which game its world expects. */
const gameOf = (expected: EventExpectedGame) =>
  expected.state === 'current' ? expected.live.game.id : null;

describe('the reason of a changed expected game', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let team1: number;
  let nov7: number;
  let nov10: number;
  let nov13: number;

  beforeEach(async () => {
    const restoreClock = installFakeClock(fixedClock(NOW));
    const database = await createTestDatabase();
    db = database.db;
    await insertLeagueSeason(db, '2026-27');
    const [team] = await db
      .select({ id: teamSourceRefs.teamId })
      .from(teamSourceRefs)
      .where(eq(teamSourceRefs.sourceTeamRef, '1'));
    team1 = team?.id ?? 0;
    await insertPlayer(db, { overrides: { currentTeamId: team1 } });
    await insertBoxScores(db, { playerId: P01, source: 'p01', season: '2026-27' });
    ({ gameId: nov7 } = await teamOneGameOn(db, '2026-11-07'));
    ({ gameId: nov10 } = await teamOneGameOn(db, '2026-11-10'));
    ({ gameId: nov13 } = await teamOneGameOn(db, '2026-11-13'));
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  const setGame = async (gameId: number, values: Partial<typeof games.$inferInsert>) =>
    db.update(games).set(values).where(eq(games.id, gameId));
  const startAt = async (gameId: number, at: EpochMs) =>
    setGame(gameId, { scheduledStartAt: new Date(at) });

  /** What an event dated at `referenceAt` expects, as the database stands. */
  const expectedAfter = async (referenceAt: EpochMs) =>
    db.transaction(async (tx) =>
      eventExpectedGame(tx, { origin: 'detected', playerId: P01, referenceAt }),
    );

  const changeOf = async (
    entry: ExpectedGameComparison['entry'],
    expected: EventExpectedGame,
  ): Promise<ExpectedGameChange | null> =>
    db.transaction(async (tx) =>
      expectedGameChange(tx, { playerId: P01, entry, next: { eventId: EVENT_ID, expected } }),
    );

  /** The change of an entry that recorded `gameId` at `recordedAt`, `expected` being expected now. */
  const changeFrom = async (gameId: number, recordedAt: EpochMs, expected: EventExpectedGame) =>
    changeOf({ gameId, scheduledStartAt: new Date(recordedAt) }, expected);

  /** Has that player join another team of the league at `at`; gives that team's next game. */
  async function joinAnotherTeam(at: EpochMs): Promise<EventExpectedGame> {
    const [other] = await db
      .select({ teamId: games.homeTeamId })
      .from(games)
      .where(
        and(
          eq(games.gameDayOn, '2026-11-10'),
          ne(games.homeTeamId, team1),
          ne(games.awayTeamId, team1),
        ),
      );
    await db.insert(playerTeamChanges).values({
      playerId: P01,
      changedAt: new Date(at),
      previousTeamId: team1,
      newTeamId: other?.teamId ?? 0,
      origin: 'entered',
    });
    return expectedAfter(at);
  }

  it.each(['canceled', 'postponed'] as const)(
    '[ALE-23] [CL-STA-17] gives the status of a game that is %s, before the move of its start',
    async (status) => {
      await startAt(nov10, november(10, 19));
      await setGame(nov10, { status });
      const expected = await expectedAfter(NOW);
      const unmoved = await changeFrom(nov10, november(10, 19), expected);
      await startAt(nov10, november(9, 19));
      const moved = await changeFrom(nov10, november(10, 19), expected);
      expect(gameOf(expected)).toBe(nov13);
      expect([unmoved, moved]).toStrictEqual([{ reason: status }, { reason: status }]);
    },
  );

  it('[ALE-23] names the event of the game expected now when the old game was played, whether that event has a known game or not', async () => {
    await startAt(nov7, november(7, 19));
    const expected = await expectedAfter(NOW);
    const known = await changeFrom(nov7, november(7, 19), expected);
    const unknown = await changeFrom(nov7, november(7, 19), UNKNOWN);
    const change = { reason: 'reference_date_moved', eventId: EVENT_ID };
    expect(gameOf(expected)).toBe(nov10);
    expect([known, unknown]).toStrictEqual([change, change]);
  });

  it('[ALE-23] names that event too when the old game moved to another day before it was played', async () => {
    await startAt(nov7, november(7, 19));
    const change = await changeFrom(nov7, november(6, 19), await expectedAfter(NOW));
    expect(change).toStrictEqual({ reason: 'reference_date_moved', eventId: EVENT_ID });
  });

  it('[ALE-23] [CL-ALE-20] gives no reason for a game that was played and is still the expected one, unless it moved to another day', async () => {
    await startAt(nov7, november(7, 19));
    const expected = await expectedAfter(november(7, 12));
    const sameDay = await changeFrom(nov7, november(7, 19), expected);
    const nextDay = await changeFrom(nov7, november(6, 19), expected);
    expect(gameOf(expected)).toBe(nov7);
    expect([sameDay, nextDay]).toStrictEqual([null, { reason: 'postponed' }]);
  });

  it('[ALE-23] never says that the player did not play a final game whose lines are not published', async () => {
    await startAt(nov10, november(10, 19));
    await setGame(nov10, FINAL);
    const expected = await expectedAfter(november(11, 12));
    const known = await changeFrom(nov10, november(10, 19), expected);
    const unknown = await changeFrom(nov10, november(10, 19), UNKNOWN);
    const change = { reason: 'reference_date_moved', eventId: EVENT_ID };
    expect(gameOf(expected)).toBe(nov13);
    expect([known, unknown]).toStrictEqual([change, change]);
  });

  it('[ALE-23] [CL-ALE-20] tells a game moved to a later day from one moved to an earlier day, that game being still expected', async () => {
    const changes = [];
    for (const day of [11, 9]) {
      await startAt(nov10, november(day, 19));
      const expected = await expectedAfter(NOW);
      expect(gameOf(expected)).toBe(nov10);
      changes.push(await changeFrom(nov10, november(10, 19), expected));
    }
    expect(changes).toStrictEqual([{ reason: 'postponed' }, { reason: 'brought_forward' }]);
  });

  it('[ALE-23] [CL-ALE-20] gives the move to another day when another game is expected, even once the moved game is final without the player', async () => {
    await startAt(nov10, november(14, 19));
    const later = await expectedAfter(NOW);
    const postponed = await changeFrom(nov10, november(10, 19), later);
    await startAt(nov10, november(11, 19));
    await setGame(nov10, FINAL_WITHOUT_PLAYER);
    const missed = await expectedAfter(NOW);
    const postponedThenMissed = await changeFrom(nov10, november(10, 19), missed);
    expect([gameOf(later), gameOf(missed)]).toStrictEqual([nov13, nov13]);
    expect([postponed, postponedThenMissed]).toStrictEqual([
      { reason: 'postponed' },
      { reason: 'postponed' },
    ]);
  });

  it.each([
    {
      day: 'an ordinary day',
      first: Date.UTC(2026, 10, 10, 5, 0),
      last: Date.UTC(2026, 10, 11, 4, 59),
      next: Date.UTC(2026, 10, 11, 5, 0),
    },
    {
      day: 'the day that daylight-saving time ends',
      first: Date.UTC(2026, 10, 1, 4, 0),
      last: Date.UTC(2026, 10, 2, 4, 59),
      next: Date.UTC(2026, 10, 2, 5, 0),
    },
    {
      day: 'the day that daylight-saving time starts',
      first: Date.UTC(2027, 2, 14, 5, 0),
      last: Date.UTC(2027, 2, 15, 3, 59),
      next: Date.UTC(2027, 2, 15, 4, 0),
    },
  ])(
    '[ALE-23] [CL-ALE-20] bounds $day by its US Eastern midnights',
    async ({ first, last, next }) => {
      const move = async (from: number, to: number) => {
        await startAt(nov10, toEpochMs(to));
        const expected = await expectedAfter(toEpochMs(to - 1));
        expect(gameOf(expected)).toBe(nov10);
        return changeFrom(nov10, toEpochMs(from), expected);
      };
      expect(await move(first, last)).toBeNull();
      expect(await move(last, first)).toBeNull();
      expect(await move(last, next)).toStrictEqual({ reason: 'postponed' });
      expect(await move(next, last)).toStrictEqual({ reason: 'brought_forward' });
    },
  );

  it('[CL-ALE-20] [CL-STA-14] gives no reason when a time to be determined is published for the same day, and "postponed" for the next day', async () => {
    const deemedStart = november(10, 0);
    const changes = [];
    for (const day of [10, 11]) {
      await setGame(nov10, {
        scheduledStartAt: new Date(november(day, 19)),
        isStartTimeTbd: false,
      });
      changes.push(await changeFrom(nov10, deemedStart, await expectedAfter(NOW)));
    }
    expect(changes).toStrictEqual([null, { reason: 'postponed' }]);
  });

  it('[ALE-23] gives "brought forward" for a game moved from 21:00 to 15:00, before its event dated at 16:00 the same day', async () => {
    await startAt(nov10, november(10, 15));
    const expected = await expectedAfter(november(10, 16));
    expect(gameOf(expected)).toBe(nov13);
    expect(await changeFrom(nov10, november(10, 21), expected)).toStrictEqual({
      reason: 'brought_forward',
    });
  });

  it('[ALE-23] says that the player did not play a game moved earlier inside its day, then final without them', async () => {
    await startAt(nov10, november(10, 19));
    await setGame(nov10, FINAL_WITHOUT_PLAYER);
    const expected = await expectedAfter(NOW);
    expect(gameOf(expected)).toBe(nov13);
    expect(await changeFrom(nov10, november(10, 19, 30), expected)).toStrictEqual({
      reason: 'player_did_not_play',
    });
  });

  it('[ALE-23] says that the player did not play a game final without them, whose start did not move', async () => {
    await startAt(nov10, november(10, 19));
    await setGame(nov10, FINAL_WITHOUT_PLAYER);
    const expected = await expectedAfter(NOW);
    expect(gameOf(expected)).toBe(nov13);
    expect(await changeFrom(nov10, november(10, 19), expected)).toStrictEqual({
      reason: 'player_did_not_play',
    });
  });

  it('[ALE-23] says that the player did not play a game of the team they left before it started, whether its start moved earlier inside its day or not', async () => {
    await startAt(nov10, november(10, 19));
    const expected = await joinAnotherTeam(NOW);
    const unmoved = await changeFrom(nov10, november(10, 19), expected);
    const moved = await changeFrom(nov10, november(10, 19, 30), expected);
    expect(expected).toMatchObject({ state: 'current' });
    expect(gameOf(expected)).not.toBe(nov10);
    expect([unmoved, moved]).toStrictEqual([
      { reason: 'player_did_not_play' },
      { reason: 'player_did_not_play' },
    ]);
  });

  it('[ALE-23] says that a player without a team did not play a game that did not move, no game being known', async () => {
    await startAt(nov10, november(10, 19));
    await db.insert(playerTeamChanges).values({
      playerId: P01,
      changedAt: new Date(NOW),
      previousTeamId: team1,
      newTeamId: null,
      origin: 'entered',
    });
    const expected = await expectedAfter(NOW);
    expect(expected.state).toBe('unknown');
    expect(await changeFrom(nov10, november(10, 19), expected)).toStrictEqual({
      reason: 'player_did_not_play',
    });
  });

  it('[ALE-23] gives "brought forward" when another game of the team, at home or away, now comes before a game that did not move', async () => {
    await startAt(nov10, november(10, 19));
    await startAt(nov13, november(9, 19));
    const [row] = await db.select().from(games).where(eq(games.id, nov10));
    const opponent = row?.homeTeamId === team1 ? row.awayTeamId : row?.homeTeamId;
    const expected = await expectedAfter(NOW);
    const changes = [];
    for (const [homeTeamId, awayTeamId] of [
      [team1, opponent],
      [opponent, team1],
    ]) {
      await setGame(nov10, { homeTeamId, awayTeamId });
      changes.push(await changeFrom(nov10, november(10, 19), expected));
    }
    expect(gameOf(expected)).toBe(nov13);
    expect(changes).toStrictEqual([{ reason: 'brought_forward' }, { reason: 'brought_forward' }]);
  });

  it('[ALE-23] compares the game expected now with the start that the old game has now, in both directions', async () => {
    await startAt(nov10, november(10, 22));
    await startAt(nov13, november(10, 20));
    const before = await expectedAfter(NOW);
    const broughtForward = await changeFrom(nov10, november(10, 19), before);
    await startAt(nov13, november(13, 19));
    const after = await expectedAfter(november(11, 12));
    const postponed = await changeFrom(nov10, november(10, 19), after);
    expect([gameOf(before), gameOf(after)]).toStrictEqual([nov13, nov13]);
    expect([broughtForward, postponed]).toStrictEqual([
      { reason: 'brought_forward' },
      { reason: 'postponed' },
    ]);
  });

  it('[ALE-23] throws for an entry without a game or a start, which is not current, and for a missing game', async () => {
    const scheduledStartAt = new Date(NOW);
    await expect(changeOf({ gameId: null, scheduledStartAt }, UNKNOWN)).rejects.toThrow(
      'holds no game',
    );
    await expect(changeOf({ gameId: nov10, scheduledStartAt: null }, UNKNOWN)).rejects.toThrow(
      'holds no game',
    );
    await expect(changeOf({ gameId: 999_999, scheduledStartAt }, UNKNOWN)).rejects.toThrow(
      'Game 999999 of a sheet is missing',
    );
  });
});
