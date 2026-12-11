import { asc, eq, inArray } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  cases,
  createTestDatabase,
  events,
  followedPlayers,
  games,
  teamSourceRefs,
  trackedCaseDecisions,
} from '@/lib/db';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';
import { trackedCasesOfPlayer } from '@/lib/tracking';

import { leaguePlayerId } from '../factories/players';
import { teamOneGameOn } from '../factories/tracking';
import { applyScenarios } from '../scenarios';
import { DATABASE_TEST_TIMEOUT_MS } from '../timeouts';
import { alertsTrackingTelegramLot2Validation } from './alerts-tracking-telegram-lot2-validation';

import type { Database } from '@/lib/db';

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const AT = toEpochMs(Date.UTC(2026, 10, 20, 17, 0));
const P06 = leaguePlayerId('p06');
const P08 = leaguePlayerId('p08');
// The 19:30 US Eastern tip-offs of the first six games of team 1 in 2024-25, a round every
// three days from 22 October, summer time until the fifth, on 3 November; and that of the first
// game of team 4 in 2025-26, on 21 October 2025.
const START = {
  testingSet: toEpochMs(Date.UTC(2024, 9, 22, 23, 30)),
  lateForecast: toEpochMs(Date.UTC(2024, 9, 25, 23, 30)),
  recordedAfterTipOff: toEpochMs(Date.UTC(2024, 9, 28, 23, 30)),
  excludedAfterTipOff: toEpochMs(Date.UTC(2024, 9, 31, 23, 30)),
  replacedGame: toEpochMs(Date.UTC(2024, 10, 4, 0, 30)),
  measuredGameChanged: toEpochMs(Date.UTC(2024, 10, 7, 0, 30)),
};
const TEAM_FOUR_TIP_OFF = toEpochMs(Date.UTC(2025, 9, 21, 23, 30));
const PROFILE_FORECAST = {
  source: 'player_profile',
  level: 'possible',
  direction: 'increase',
  announcedMeanGap: 0.42,
  caseCount: 7,
  profileConfidence: 'medium',
};
const TREND_FORECAST = {
  source: 'general_trend',
  level: 'probable',
  direction: 'increase',
  announcedMeanGap: 0.3,
  caseCount: 12,
  profileConfidence: 'high',
};

describe(
  'the validation part of the world of alerts, tracking and Telegram, Lot 2',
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

    /** Applies the validation table as `/api/test/seed` does, after the reference data. */
    async function seedTable(): Promise<void> {
      await expect(applyScenarios(db, ['validation-table'])).resolves.toStrictEqual({
        ok: true,
        value: ['validation-table'],
      });
    }

    it('names its scenario', () => {
      expect(Object.keys(alertsTrackingTelegramLot2Validation)).toStrictEqual(['validation-table']);
    });

    it('[SUI-06] [SUI-17] [SUI-24] [SUI-25] [CL-SUI-02] [CL-SUI-19] loads tracked cases in the testing set, with a late forecast, recorded after tip-off and touched by post-tip-off decisions', async () => {
      await seedTable();

      await expect(trackedCasesOfPlayer(db, P06)).resolves.toMatchObject([
        {
          status: 'measured',
          createdAt: START.testingSet - DAY_MS,
          measuredGame: { scheduledStartAt: START.testingSet },
          recordingTiming: 'recorded_in_time',
          forecastVersions: [
            { effectiveAt: START.testingSet - DAY_MS, forecast: PROFILE_FORECAST },
          ],
          forecast: { state: 'frozen', forecast: PROFILE_FORECAST, frozenAt: START.testingSet },
          category: 'confirmed',
          decisions: [],
        },
        {
          status: 'measured',
          measuredGame: { scheduledStartAt: START.lateForecast },
          recordingTiming: 'recorded_in_time',
          forecastVersions: [{ effectiveAt: START.lateForecast - DAY_MS, forecast: null }],
          forecast: {
            state: 'late',
            forecast: TREND_FORECAST,
            frozenAt: START.lateForecast + DAY_MS,
          },
          category: 'refuted',
          decisions: [],
        },
        {
          status: 'measured',
          createdAt: START.recordedAfterTipOff + 2 * HOUR_MS,
          measuredGame: { scheduledStartAt: START.recordedAfterTipOff },
          recordingTiming: 'recorded_after_tip_off',
          forecastVersions: [],
          forecast: {
            state: 'none',
            frozenAt: START.recordedAfterTipOff,
            awaitingLateForecast: false,
          },
          category: 'no_forecast',
          decisions: [],
        },
        {
          status: 'excluded',
          measuredGame: { scheduledStartAt: START.excludedAfterTipOff },
          recordingTiming: 'recorded_in_time',
          category: 'neutral',
          decisions: [
            {
              kind: 'case_excluded',
              effect: 'exit',
              playerEventId: null,
              decidedAt: START.excludedAfterTipOff + DAY_MS,
              replacedGameStartAt: null,
              isPostTipOff: true,
            },
          ],
        },
        {
          status: 'measured',
          createdAt: START.replacedGame - DAY_MS,
          measuredGame: { scheduledStartAt: START.measuredGameChanged },
          recordingTiming: 'recorded_in_time',
          forecast: { state: 'frozen', forecast: PROFILE_FORECAST, frozenAt: START.replacedGame },
          category: 'confirmed',
          decisions: [
            {
              kind: 'reference_date_corrected',
              effect: 'measured_game_change',
              decidedAt: START.replacedGame + HOUR_MS,
              replacedGameStartAt: START.replacedGame,
              isPostTipOff: true,
            },
          ],
        },
      ]);
    });

    it('measures each case at its game, a final gap over a final baseline, its detected event public at its creation', async () => {
      await seedTable();

      const game = await teamOneGameOn(db, '2024-10-22');
      const [measured] = await db
        .select()
        .from(cases)
        .where(eq(cases.playerId, P06))
        .orderBy(asc(cases.id))
        .limit(1);
      expect(measured).toMatchObject({
        eventTypeId: 'media-storm',
        origin: 'tracked',
        status: 'measured',
        statusReason: null,
        statusWithoutDecision: null,
        measuredGameId: game.gameId,
        baselineSeason: '2024-25',
        baselinePhase: 'regular_season',
        baselineGameCount: 9,
        baselineMean: 12.4,
        baselineStandardDeviation: 3.1,
        baselineStatus: 'final',
        baselineIsPartial: false,
        normalizedGap: 0.5,
        gapStatus: 'final',
        referenceInstantOrigin: 'known_instant',
        referenceInstantAt: new Date(game.scheduledStartAt - DAY_MS),
        computedAt: new Date(game.scheduledStartAt + DAY_MS),
      });
      expect(measured?.performanceIndex).toBeCloseTo(13.95);
      const caseIds = db.select({ id: cases.id }).from(cases).where(eq(cases.playerId, P06));
      await expect(
        db
          .select({
            origin: events.origin,
            referenceAt: events.referenceAt,
            createdAt: events.createdAt,
          })
          .from(events)
          .where(inArray(events.caseId, caseIds))
          .orderBy(asc(events.id))
          .limit(1),
      ).resolves.toStrictEqual([
        {
          origin: 'detected',
          referenceAt: new Date(game.scheduledStartAt - DAY_MS),
          createdAt: new Date(game.scheduledStartAt - DAY_MS),
        },
      ]);
      await expect(db.$count(events, inArray(events.caseId, caseIds))).resolves.toBe(5);
      await expect(
        db
          .select({ status: cases.statusWithoutDecision })
          .from(cases)
          .where(eq(cases.status, 'excluded')),
      ).resolves.toStrictEqual([{ status: 'measured' }]);
    });

    it('[CL-SUI-11] [SUI-23] loads the archived row of a withdrawn player, his case of 2025-26 with team 4 in the testing set', async () => {
      await seedTable();

      await expect(
        db
          .select({ status: followedPlayers.status })
          .from(followedPlayers)
          .where(inArray(followedPlayers.id, [P06, P08]))
          .orderBy(asc(followedPlayers.displayName)),
      ).resolves.toStrictEqual([{ status: 'withdrawn' }, { status: 'active' }]);
      const archived = await trackedCasesOfPlayer(db, P08);
      expect(archived).toMatchObject([
        {
          status: 'measured',
          createdAt: TEAM_FOUR_TIP_OFF - DAY_MS,
          measuredGame: { scheduledStartAt: TEAM_FOUR_TIP_OFF },
          recordingTiming: 'recorded_in_time',
          forecast: { state: 'frozen', forecast: PROFILE_FORECAST, frozenAt: TEAM_FOUR_TIP_OFF },
          category: 'confirmed',
        },
      ]);
      const [team] = await db
        .select({ id: teamSourceRefs.teamId })
        .from(teamSourceRefs)
        .where(eq(teamSourceRefs.sourceTeamRef, '4'));
      const [game] = await db
        .select({ season: games.season, home: games.homeTeamId, away: games.awayTeamId })
        .from(games)
        .where(eq(games.id, archived[0]?.measuredGame?.gameId ?? 0));
      expect(game?.season).toBe('2025-26');
      expect([game?.home, game?.away]).toContain(team?.id);
    });

    it('leaves the table as it is once applied', async () => {
      await seedTable();
      await seedTable();

      await expect(db.$count(cases, inArray(cases.playerId, [P06, P08]))).resolves.toBe(6);
      await expect(db.$count(trackedCaseDecisions)).resolves.toBe(2);
    });
  },
);
