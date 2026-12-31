import { and, eq, ne } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  createTestDatabase,
  followedPlayers,
  games,
  incidents,
  playerTeamChanges,
  teamSourceRefs,
} from '@/lib/db';
import { teamRecords } from '@/lib/games';
import { err, ok } from '@/lib/result';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertBoxScores,
  insertLeagueSeason,
  insertPlayer,
  leaguePlayerId,
  teamOneGameOn,
} from '@/lib/testing';
import { fixedClock, gameDayStart, installFakeClock, toEpochMs, toIsoDate } from '@/lib/time';

import {
  eventExpectedGame,
  expectedGameEntry,
  expectedGameFacts,
  unknownReasonOf,
} from './produce-expected-game';

import type { EventExpectedGame, ExpectedGameSubject } from './produce-expected-game';
import type { Database } from '@/lib/db';
import type { NoNextGameReason } from '@/lib/stats-engine';

// Sunday 8 November 2026, noon in New York: 2026-27 is played up to the 7th, and team 1
// plays next on the 10th, the 13th and the 16th.
const NOW = toEpochMs(Date.UTC(2026, 10, 8, 17, 0));
const MINUTE_MS = 60_000;
// Monday 15 January 2029, a day that no stored season covers.
const UNREAD_DAY = toEpochMs(Date.UTC(2029, 0, 15, 17, 0));
const P01 = leaguePlayerId('p01');

/** The answer "no game scheduled" for `reason`. */
const noGame = (reason: NoNextGameReason) => ok({ kind: 'no_game_scheduled' as const, reason });

/** The read's game, his team and the game its instant follows; or its unknown reason. */
const summary = (expected: EventExpectedGame) =>
  expected.state === 'current'
    ? [expected.live.game.id, expected.live.teamId, expected.passedGameId]
    : expected.unknownReason;

describe('unknownReasonOf', () => {
  it('[CL-ALE-18] [STA-26] records the off-season for the off-season', () => {
    expect(unknownReasonOf(noGame('offseason'), false)).toBe('offseason');
  });

  it('[CL-ALE-18] [STA-26] records an unpublished schedule as such', () => {
    expect(unknownReasonOf(noGame('schedule_not_published'), false)).toBe('schedule_not_published');
  });

  it('[CL-ALE-18] [STA-26] records a player without a team as such', () => {
    expect(unknownReasonOf(noGame('player_without_team'), false)).toBe('player_without_team');
  });

  it('[CL-ALE-18] records the off-season for a player whose team is eliminated', () => {
    expect(unknownReasonOf(noGame('team_eliminated'), false)).toBe('offseason');
  });

  it('[CL-ALE-18] records an unpublished schedule for a day whose schedule is not read', () => {
    const unread = err({
      kind: 'schedule_not_read' as const,
      candidates: ['2027-28', '2028-29'] as const,
    });
    expect(unknownReasonOf(unread, false)).toBe('schedule_not_published');
  });

  it('[CL-ALE-18] [ALE-15] records the stats source unavailable while its incident is open, before any other reason', () => {
    const unread = err({
      kind: 'schedule_not_read' as const,
      candidates: ['2027-28', '2028-29'] as const,
    });
    expect([
      unknownReasonOf(noGame('offseason'), true),
      unknownReasonOf(unread, true),
    ]).toStrictEqual(['stats_source_unavailable', 'stats_source_unavailable']);
  });

  it('[CL-ALE-18] throws for a player that does not exist, a bug, whatever incident is open', () => {
    const missing = err({ kind: 'player_not_found' as const });
    expect(() => unknownReasonOf(missing, true)).toThrow('does not exist');
  });
});

describe('the expected game of an event on a sheet', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let team1: number;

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
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  const read = async (subject: ExpectedGameSubject) =>
    db.transaction(async (tx) => eventExpectedGame(tx, subject));
  const entryOf = async (expected: EventExpectedGame) =>
    db.transaction(async (tx) =>
      expectedGameEntry(tx, { alertSheetId: 5, expected, recordedAt: new Date(NOW) }),
    );

  /** The team that team 1 plays in the game `gameId`. */
  async function opponentIn(gameId: number): Promise<number> {
    const [row] = await db.select().from(games).where(eq(games.id, gameId));
    const opponent = row?.homeTeamId === team1 ? row.awayTeamId : row?.homeTeamId;
    return opponent ?? 0;
  }

  /** Has team 1 play the game `gameId` at home or away, against the same opponent. */
  async function onSide(gameId: number, isHome: boolean) {
    const opponent = await opponentIn(gameId);
    const [homeTeamId, awayTeamId] = isHome ? [team1, opponent] : [opponent, team1];
    await db.update(games).set({ homeTeamId, awayTeamId }).where(eq(games.id, gameId));
  }

  it('[ALE-15] [SUI-03] [CL-ALE-02] gives a detected event the first game of his team after its reference instant, no game of its day being passed', async () => {
    const nov10 = await teamOneGameOn(db, '2026-11-10');
    const expected = await read({ origin: 'detected', playerId: P01, referenceAt: NOW });
    expect(summary(expected)).toStrictEqual([nov10.gameId, team1, null]);
  });

  it('[ALE-15] [CL-ALE-02] names the game of the reference day whose tip-off the reference instant follows', async () => {
    const nov7 = await teamOneGameOn(db, '2026-11-07');
    const nov10 = await teamOneGameOn(db, '2026-11-10');
    const referenceAt = toEpochMs(nov7.scheduledStartAt + MINUTE_MS);
    const expected = await read({ origin: 'detected', playerId: P01, referenceAt });
    expect(summary(expected)).toStrictEqual([nov10.gameId, team1, nov7.gameId]);
  });

  it('[ALE-15] [CL-ALE-02] gives an event published on a game day before its tip-off that game, none passed, and one published at its tip-off the next game', async () => {
    const nov7 = await teamOneGameOn(db, '2026-11-07');
    const nov10 = await teamOneGameOn(db, '2026-11-10');
    const subject = { origin: 'detected', playerId: P01 } as const;
    const beforeTipOff = await read({
      ...subject,
      referenceAt: toEpochMs(nov7.scheduledStartAt - MINUTE_MS),
    });
    const atTipOff = await read({ ...subject, referenceAt: nov7.scheduledStartAt });
    expect([summary(beforeTipOff), summary(atTipOff)]).toStrictEqual([
      [nov7.gameId, team1, null],
      [nov10.gameId, team1, nov7.gameId],
    ]);
  });

  it('[ALE-15] [CL-ALE-02] names the passed game whether his team plays it at home or away', async () => {
    const nov7 = await teamOneGameOn(db, '2026-11-07');
    const referenceAt = toEpochMs(nov7.scheduledStartAt + MINUTE_MS);
    const passed = [];
    for (const isHome of [true, false]) {
      await onSide(nov7.gameId, isHome);
      const expected = await read({ origin: 'detected', playerId: P01, referenceAt });
      passed.push(expected.state === 'current' && expected.passedGameId);
    }
    expect(passed).toStrictEqual([nov7.gameId, nov7.gameId]);
  });

  it('[ALE-15] [CL-ALE-02] names the latest of two games of the reference day as passed, the greater number of two that start together, and no other team’s game', async () => {
    const nov7 = await teamOneGameOn(db, '2026-11-07');
    const nov13 = await teamOneGameOn(db, '2026-11-13');
    const [other] = await db
      .select({ id: games.id })
      .from(games)
      .where(
        and(
          eq(games.gameDayOn, '2026-11-07'),
          ne(games.homeTeamId, team1),
          ne(games.awayTeamId, team1),
        ),
      );
    const startAfter = async (gameId: number, minutes: number) =>
      db
        .update(games)
        .set({
          gameDayOn: '2026-11-07',
          scheduledStartAt: new Date(nov7.scheduledStartAt + minutes * MINUTE_MS),
        })
        .where(eq(games.id, gameId));
    await startAfter(nov13.gameId, 1);
    await startAfter(other?.id ?? 0, 2);
    const referenceAt = toEpochMs(nov7.scheduledStartAt + 3 * MINUTE_MS);
    const passed = async () => {
      const expected = await read({ origin: 'detected', playerId: P01, referenceAt });
      return expected.state === 'current' && expected.passedGameId;
    };
    expect(await passed()).toBe(nov13.gameId);
    await startAfter(nov13.gameId, 0);
    expect(await passed()).toBe(Math.max(nov7.gameId, nov13.gameId));
  });

  it('[CL-ALE-02] names no game whose time is to be determined, or that was postponed or canceled, as passed', async () => {
    const nov7 = await teamOneGameOn(db, '2026-11-07');
    const referenceAt = toEpochMs(nov7.scheduledStartAt + MINUTE_MS);
    await db.update(games).set({ isStartTimeTbd: true }).where(eq(games.id, nov7.gameId));
    const tbd = await read({ origin: 'detected', playerId: P01, referenceAt });
    await db
      .update(games)
      .set({ isStartTimeTbd: false, status: 'postponed', homeScore: null, awayScore: null })
      .where(eq(games.id, nov7.gameId));
    const postponed = await read({ origin: 'detected', playerId: P01, referenceAt });
    await db.update(games).set({ status: 'canceled' }).where(eq(games.id, nov7.gameId));
    const canceled = await read({ origin: 'detected', playerId: P01, referenceAt });
    expect(
      [tbd, postponed, canceled].map(
        (expected) => expected.state === 'current' && expected.passedGameId,
      ),
    ).toStrictEqual([null, null, null]);
  });

  it('[CL-ALE-13] gives a calendar-derived event its derived game, which no instant follows', async () => {
    const nov13 = await teamOneGameOn(db, '2026-11-13');
    const expected = await read({ origin: 'calendar', playerId: P01, derivedGameId: nov13.gameId });
    expect(summary(expected)).toStrictEqual([nov13.gameId, team1, null]);
  });

  it('[CL-ALE-13] gives a calendar-derived event its derived game when that game starts at the very start of its US day', async () => {
    const nov13 = await teamOneGameOn(db, '2026-11-13');
    const dayStart = gameDayStart(toIsoDate('2026-11-13'));
    await db
      .update(games)
      .set({ scheduledStartAt: new Date(dayStart) })
      .where(eq(games.id, nov13.gameId));
    const expected = await read({ origin: 'calendar', playerId: P01, derivedGameId: nov13.gameId });
    expect(summary(expected)).toStrictEqual([nov13.gameId, team1, null]);
  });

  it('[CL-ALE-13] throws for a derived game that is not his expected game, a bug of the derivation', async () => {
    const [other] = await db
      .select({ id: games.id })
      .from(games)
      .where(
        and(
          eq(games.gameDayOn, '2026-11-10'),
          ne(games.homeTeamId, team1),
          ne(games.awayTeamId, team1),
        ),
      );
    await expect(
      read({ origin: 'calendar', playerId: P01, derivedGameId: other?.id ?? 0 }),
    ).rejects.toThrow('is not his expected game');
  });

  it('[ALE-15] [CL-ALE-18] gives the reason no game is expected at the instant of the read, never at the event’s, the stats source’s open incident first', async () => {
    await db
      .update(followedPlayers)
      .set({ currentTeamId: null })
      .where(eq(followedPlayers.id, P01));
    await db.insert(playerTeamChanges).values({
      playerId: P01,
      changedAt: new Date(NOW - MINUTE_MS),
      previousTeamId: team1,
      newTeamId: null,
      origin: 'entered',
    });
    const subject = { origin: 'detected', playerId: P01, referenceAt: NOW } as const;
    await db.insert(incidents).values({ kind: 'stats_source_schema_changed' });
    const withoutTeam = await read(subject);
    const ofUnreadDay = await read({ ...subject, referenceAt: UNREAD_DAY });
    await db.insert(incidents).values({ kind: 'stats_source_unavailable' });
    const unavailable = await read(subject);
    expect([summary(withoutTeam), summary(ofUnreadDay), summary(unavailable)]).toStrictEqual([
      'player_without_team',
      'player_without_team',
      'stats_source_unavailable',
    ]);
  });

  it('[ALE-15] [CL-ALE-02] [CL-ALE-20] records the game with the start and time-TBD flag of its row, the side, the opponent of that side and the passed game', async () => {
    const nov7 = await teamOneGameOn(db, '2026-11-07');
    const nov10 = await teamOneGameOn(db, '2026-11-10');
    await db.update(games).set({ isStartTimeTbd: true }).where(eq(games.id, nov10.gameId));
    const referenceAt = toEpochMs(nov7.scheduledStartAt + MINUTE_MS);
    const entries = [];
    for (const isHome of [true, false]) {
      await onSide(nov10.gameId, isHome);
      entries.push(await entryOf(await read({ origin: 'detected', playerId: P01, referenceAt })));
    }
    const recorded = {
      alertSheetId: 5,
      state: 'current',
      gameId: nov10.gameId,
      scheduledStartAt: new Date(nov10.scheduledStartAt),
      isStartTimeTbd: true,
      opponentTeamId: await opponentIn(nov10.gameId),
      passedGameId: nov7.gameId,
      recordedAt: new Date(NOW),
    };
    expect(entries).toStrictEqual([
      { ...recorded, isHome: true },
      { ...recorded, isHome: false },
    ]);
  });

  it('[ALE-15] [CL-ALE-20] records an unknown game with its reason, without a start and not to be determined', async () => {
    const entry = await entryOf({ state: 'unknown', unknownReason: 'offseason' });
    expect(entry).toStrictEqual({
      alertSheetId: 5,
      state: 'unknown',
      unknownReason: 'offseason',
      recordedAt: new Date(NOW),
      isStartTimeTbd: false,
    });
  });

  it('[CA-ALE-08] [ALE-15] [SEN-14] reads the facts of an elimination game of the playoffs for its known context', async () => {
    const nov13 = await teamOneGameOn(db, '2026-11-13');
    await db
      .update(games)
      .set({ phase: 'playoffs', isEliminationGame: true })
      .where(eq(games.id, nov13.gameId));
    const [row] = await db.select().from(games).where(eq(games.id, nov13.gameId));
    const isHome = row?.homeTeamId === team1;
    const facts = await db.transaction(async (tx) =>
      expectedGameFacts(tx, { gameId: nov13.gameId, isHome }),
    );
    expect(facts).toStrictEqual({
      game: { phase: 'playoffs', homeTeamId: row?.homeTeamId, awayTeamId: row?.awayTeamId },
      teamId: team1,
      isEliminationGame: true,
      teamRecords: await teamRecords(db, '2026-27', nov13.gameId),
    });
  });

  it('[SEN-15] [CL-ALE-19] leaves the expected game out of its season’s records, even once it has a score', async () => {
    const nov13 = await teamOneGameOn(db, '2026-11-13');
    await db
      .update(games)
      .set({ status: 'final', homeScore: 101, awayScore: 99 })
      .where(eq(games.id, nov13.gameId));
    const [row] = await db.select().from(games).where(eq(games.id, nov13.gameId));
    const home = row?.homeTeamId ?? 0;
    const facts = await db.transaction(async (tx) =>
      expectedGameFacts(tx, { gameId: nov13.gameId, isHome: home === team1 }),
    );
    const records = await teamRecords(db, '2026-27');
    const withIt = records.season.get(home);
    expect(facts.teamRecords.season.get(home)).toStrictEqual({
      wins: (withIt?.wins ?? 0) - 1,
      losses: withIt?.losses,
    });
  });

  it('[CL-STA-14] throws for a team game whose team is still to be determined', async () => {
    const nov13 = await teamOneGameOn(db, '2026-11-13');
    const [row] = await db.select().from(games).where(eq(games.id, nov13.gameId));
    const isHome = row?.homeTeamId === team1;
    await db
      .update(games)
      .set(isHome ? { awayTeamId: null } : { homeTeamId: null })
      .where(eq(games.id, nov13.gameId));
    await expect(
      db.transaction(async (tx) => expectedGameFacts(tx, { gameId: nov13.gameId, isHome })),
    ).rejects.toThrow('still to be determined');
  });

  it('[ALE-15] throws for a game of a sheet that is missing', async () => {
    await expect(
      db.transaction(async (tx) => expectedGameFacts(tx, { gameId: 999_999, isHome: true })),
    ).rejects.toThrow('is missing');
  });
});
