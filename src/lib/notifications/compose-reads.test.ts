import { eq } from 'drizzle-orm';
import fc from 'fast-check';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import { createTestDatabase, eventTypes, games, teams, teamSourceRefs } from '@/lib/db';
import {
  BIRTHDAY,
  DATABASE_TEST_TIMEOUT_MS,
  insertCalendarCase,
  insertDetectedEvent,
  insertEventType,
  insertLeagueSeason,
  insertPlayer,
  leaguePlayerId,
  teamOneGameOn,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs, toIsoDate } from '@/lib/time';

import { designations, hasStarted, present, typeNames } from './compose-reads';

import type { Database } from '@/lib/db';

// The reads every composer shares (TEL-06, TEL-23, DSN-35): whether a game has started, the
// names a message may write of a type, and how it designates an event.

const P01 = leaguePlayerId('p01');
const NOW = toEpochMs(Date.UTC(2026, 10, 8, 12));
const GAME_DAY = '2026-11-10';

describe('the shared reads of the composition', () => {
  it('[TEL-23] says a game has started from its start on, and never without a start', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 4_000_000_000_000 }),
        fc.integer({ min: 1, max: 10 ** 9 }),
        (start, gap) => {
          const at = toEpochMs(start);
          expect(hasStarted(at, toEpochMs(start - gap))).toBe(false);
          expect(hasStarted(at, at)).toBe(true);
          expect(hasStarted(at, toEpochMs(start + gap))).toBe(true);
          expect(hasStarted(null, at)).toBe(false);
          expect(hasStarted(undefined, at)).toBe(false);
        },
      ),
    );
  });

  it('[TEL-02] gives a value that a fact keeps, and treats its absence as a bug', () => {
    expect(present(0, 'request')).toBe(0);
    expect(() => present(null, 'request')).toThrow('The request of a message fact is missing.');
    expect(() => present(undefined, 'game')).toThrow('The game of a message fact is missing.');
  });

  describe('on a database', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
    let db: Database;
    let teamOneId: number;

    beforeEach(async () => {
      onTestFinished(installFakeClock(fixedClock(NOW)));
      const database = await createTestDatabase();
      onTestFinished(database.close);
      ({ db } = database);
      await insertEventType(db);
      await insertLeagueSeason(db, '2026-27');
      const [teamOne] = await db
        .select({ id: teamSourceRefs.teamId })
        .from(teamSourceRefs)
        .where(eq(teamSourceRefs.sourceTeamRef, '1'));
      teamOneId = teamOne?.id ?? 0;
      await insertPlayer(db, { overrides: { currentTeamId: teamOneId } });
    }, DATABASE_TEST_TIMEOUT_MS);

    it('[DSN-35] [CA-DSN-19] writes no name for an intimate-subject type, and the name of any other', async () => {
      await insertEventType(db, {
        id: 'family-matter',
        name: 'Family matter',
        isIntimateSubject: true,
      });

      const names = await typeNames(db, ['media-storm', 'family-matter']);

      expect(Object.fromEntries(names)).toStrictEqual({
        'media-storm': 'Media storm',
        'family-matter': null,
      });
      const none = await typeNames(db, []);
      expect(none.size).toBe(0);
    });

    it('[TEL-06] [CL-TEL-21] [DSN-35] [CL-STA-14] designates a calendar-derived event by its type and derived game, with the time-TBD flag the game holds, its type unnamed once marked intimate', async () => {
      const game = await teamOneGameOn(db, GAME_DAY);
      const { event } = await insertCalendarCase(db, {
        playerId: P01,
        derivedGameId: game.gameId,
        createdAt: NOW,
      });
      await db.update(games).set({ isStartTimeTbd: true }).where(eq(games.id, game.gameId));
      const [row] = await db.select().from(games).where(eq(games.id, game.gameId));
      const isHome = row?.homeTeamId === teamOneId;
      const [opponent] = await db
        .select({ name: teams.name })
        .from(teams)
        .where(eq(teams.id, (isHome ? row.awayTeamId : row?.homeTeamId) ?? 0));
      const derivedGame = {
        gameId: game.gameId,
        scheduledStartAt: game.scheduledStartAt,
        isStartTimeTbd: true,
        usDate: toIsoDate(GAME_DAY),
        opponentName: opponent?.name ?? '',
        isHome,
      };

      const named = await designations(db, [event.id]);
      await db
        .update(eventTypes)
        .set({ isIntimateSubject: true })
        .where(eq(eventTypes.id, BIRTHDAY));
      const marked = await designations(db, [event.id]);

      expect(named.get(event.id)).toStrictEqual({
        origin: 'calendar',
        typeName: "Player's birthday",
        game: derivedGame,
      });
      expect(marked.get(event.id)).toStrictEqual({
        origin: 'calendar',
        typeName: null,
        game: derivedGame,
      });
    });

    it('[TEL-06] designates no event without a reference source, and nothing for no event', async () => {
      const event = await insertDetectedEvent(db, { playerId: P01 });

      const unsourced = await designations(db, [event.id]);
      const none = await designations(db, []);

      expect(unsourced.size).toBe(0);
      expect(none.size).toBe(0);
    });
  });
});
