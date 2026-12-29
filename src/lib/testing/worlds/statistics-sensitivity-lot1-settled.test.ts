import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  cases,
  createTestDatabase,
  events,
  games,
  generalTrends,
  playerIndicators,
  profileValueVersions,
  sensitivityProfiles,
  verdictHistoryEntries,
} from '@/lib/db';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { applyScenarios, profiledPlayer } from '../scenarios';
import { DATABASE_TEST_TIMEOUT_MS } from '../timeouts';
import { statisticsSensitivityLot1 } from './statistics-sensitivity-lot1-settled';

import type { Database } from '@/lib/db';

const AT = toEpochMs(Date.UTC(2026, 10, 20, 8, 15));
const NAMES = [
  'birthday-on-next-game-day',
  'player-with-cases-of-every-status',
  'general-trend-with-history',
];
// What the whole world writes: his profiles and the trends of his two types in three views,
// the change of his default profile and of the default trend, and one value version of each
// historical-only view, the one in force.
const EVERY_ROW = { cases: 11, events: 11, profiles: 6, trends: 6, history: 2, versions: 4 };

/** The cases of the database, oldest first, with the US day of the game each is measured at. */
async function caseSummaries(db: Database) {
  return db
    .select({
      eventTypeId: cases.eventTypeId,
      origin: cases.origin,
      status: cases.status,
      statusReason: cases.statusReason,
      gameDay: games.gameDayOn,
    })
    .from(cases)
    .leftJoin(games, eq(games.id, cases.measuredGameId))
    .orderBy(asc(cases.id));
}

/** How many rows of each calculation table the database holds. */
async function calculationCounts(db: Database) {
  return {
    cases: await db.$count(cases),
    events: await db.$count(events),
    profiles: await db.$count(sensitivityProfiles),
    trends: await db.$count(generalTrends),
    history: await db.$count(verdictHistoryEntries),
    versions: await db.$count(profileValueVersions),
  };
}

const A_DAY: unknown = expect.any(String);
const STORM = { eventTypeId: 'media-storm', origin: 'historical', statusReason: null } as const;

describe(
  'the settled world of statistics and sensitivity, Lot 1',
  {
    timeout: DATABASE_TEST_TIMEOUT_MS,
  },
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

    it('names its three scenarios', () => {
      expect(Object.keys(statisticsSensitivityLot1({ profiledPlayer }))).toStrictEqual(NAMES);
    });

    it('[SEN-05] [SEN-07] [SEN-19] loads into a fresh database: seven valid cases, an excluded one, one not measurable, one that awaits the statistics of 10 November 2026, and the birthday case of a game played', async () => {
      await expect(
        applyScenarios(db, ['player-with-cases-of-every-status']),
      ).resolves.toStrictEqual({
        ok: true,
        value: ['player-with-cases-of-every-status'],
      });

      const summaries = await caseSummaries(db);
      expect(summaries.slice(0, 7)).toStrictEqual(
        Array.from({ length: 7 }, () => ({
          ...STORM,
          status: 'measured',
          gameDay: A_DAY,
        })),
      );
      expect(summaries.slice(7)).toStrictEqual([
        {
          eventTypeId: 'birthday',
          origin: 'tracked',
          status: 'not_measurable',
          statusReason: 'insufficient_baseline',
          gameDay: '2026-10-26',
        },
        { ...STORM, status: 'excluded', gameDay: '2024-11-12' },
        {
          ...STORM,
          status: 'not_measurable',
          statusReason: 'season_not_covered',
          gameDay: null,
        },
        {
          ...STORM,
          status: 'awaiting_game',
          statusReason: 'statistics_pending',
          gameDay: '2026-11-10',
        },
      ]);
      await expect(calculationCounts(db)).resolves.toStrictEqual({ ...EVERY_ROW, history: 1 });
      await expect(db.$count(playerIndicators)).resolves.toBe(1);
    });

    it.each([
      ['in the order of the world', NAMES],
      ['in the reverse order', NAMES.toReversed()],
    ])(
      '[SEN-05] combines its scenarios, %s, and leaves them as they are when applied again',
      async (_order, names) => {
        await applyScenarios(db, ['profiled-player', ...names]);
        const counts = await calculationCounts(db);
        await applyScenarios(db, [...names, 'profiled-player']);

        expect(counts).toStrictEqual(EVERY_ROW);
        await expect(calculationCounts(db)).resolves.toStrictEqual(EVERY_ROW);
      },
    );
  },
);
