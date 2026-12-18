import { eq, inArray } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { createTestDatabase, games, teamSourceRefs } from '@/lib/db';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { teamOneGameOn } from '../factories/tracking';
import { DATABASE_TEST_TIMEOUT_MS } from '../timeouts';
import {
  CURRENT_SEASON,
  finalTeamGames,
  scheduleTonight,
} from './alerts-tracking-telegram-lot2-shared';

import type { Database } from '@/lib/db';

// 20 November 2026, 12:00 US Eastern: tonight's tip-off is 19:30 US Eastern that day.
const AT = toEpochMs(Date.UTC(2026, 10, 20, 17, 0));
const TONIGHT = toEpochMs(Date.UTC(2026, 10, 21, 0, 30));
// The first game of team 4 in 2025-26, 19:30 US Eastern on 21 October 2025.
const TEAM_FOUR_FIRST_TIP_OFF = toEpochMs(Date.UTC(2025, 9, 21, 23, 30));

describe(
  'what the two parts of the world of alerts, tracking and Telegram, Lot 2 share',
  { timeout: DATABASE_TEST_TIMEOUT_MS },
  () => {
    let db: Database;

    beforeEach(async () => {
      const database = await createTestDatabase();
      db = database.db;
      const restoreClock = installFakeClock(fixedClock(AT));
      return async () => {
        restoreClock();
        await database.close();
      };
    }, DATABASE_TEST_TIMEOUT_MS);

    /** The identifiers of the teams of the league whose source identifiers are `refs`, in that order. */
    async function teams(...refs: readonly string[]): Promise<readonly number[]> {
      const rows = await db
        .select({ id: teamSourceRefs.teamId, ref: teamSourceRefs.sourceTeamRef })
        .from(teamSourceRefs)
        .where(inArray(teamSourceRefs.sourceTeamRef, [...refs]));
      return refs.map((ref) => rows.find((row) => row.ref === ref)?.id ?? 0);
    }

    it('schedules tonight’s game of team 1 at home against team 2, at 19:30 US Eastern of the clock’s game day', async () => {
      const id = await scheduleTonight(db);

      const [home, away] = await teams('1', '2');
      await expect(
        db
          .select({
            season: games.season,
            phase: games.phase,
            status: games.status,
            scheduledStartAt: games.scheduledStartAt,
            gameDayOn: games.gameDayOn,
            homeTeamId: games.homeTeamId,
            awayTeamId: games.awayTeamId,
            lastFetchedAt: games.lastFetchedAt,
          })
          .from(games)
          .where(eq(games.id, id)),
      ).resolves.toStrictEqual([
        {
          season: CURRENT_SEASON,
          phase: 'regular_season',
          status: 'scheduled',
          scheduledStartAt: new Date(TONIGHT),
          gameDayOn: '2026-11-20',
          homeTeamId: home,
          awayTeamId: away,
          lastFetchedAt: new Date(AT),
        },
      ]);
    });

    it('gives the final games of a team in a season, the earliest first, never tonight’s', async () => {
      const tonight = await scheduleTonight(db);

      const teamOne = await finalTeamGames(db, CURRENT_SEASON, '1');
      const [first, second] = await Promise.all([
        teamOneGameOn(db, '2026-10-20'),
        teamOneGameOn(db, '2026-10-23'),
      ]);
      expect(teamOne.slice(0, 2)).toStrictEqual([
        { id: first.gameId, season: CURRENT_SEASON, startAt: first.scheduledStartAt },
        { id: second.gameId, season: CURRENT_SEASON, startAt: second.scheduledStartAt },
      ]);
      expect(teamOne.map(({ id }) => id)).not.toContain(tonight);
      const starts = teamOne.map(({ startAt }) => startAt);
      expect(starts).toStrictEqual(starts.toSorted((left, right) => left - right));
      const [teamOneId = 0] = await teams('1');
      const stored = await db
        .select({
          season: games.season,
          status: games.status,
          home: games.homeTeamId,
          away: games.awayTeamId,
        })
        .from(games)
        .where(
          inArray(
            games.id,
            teamOne.map(({ id }) => id),
          ),
        );
      expect(
        stored.map((game) => [
          game.season,
          game.status,
          [game.home, game.away].includes(teamOneId),
        ]),
      ).toStrictEqual(teamOne.map(() => [CURRENT_SEASON, 'final', true]));
      const teamFour = await finalTeamGames(db, '2025-26', '4');
      expect(teamFour[0]).toStrictEqual({
        id: teamFour[0]?.id,
        season: '2025-26',
        startAt: TEAM_FOUR_FIRST_TIP_OFF,
      });
    });
  },
);
