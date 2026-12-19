import { asc, eq, inArray } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  caseManualDecisions,
  cases,
  caseTriggeredCriteria,
  createTestDatabase,
  events,
  followedPlayers,
  games,
  teamSourceRefs,
  trackedCaseDecisions,
} from '@/lib/db';
import {
  applyManualDecisions,
  caseCategory,
  decisionStanding,
  normalizedGap as gapOver,
} from '@/lib/stats-engine';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';
import { trackedCase, trackedCasesOfPlayer } from '@/lib/tracking';

import { leaguePlayerId } from '../factories/players';
import { DEFAULT_PARAMS } from '../factories/profile-cases';
import { teamOneGameOn } from '../factories/tracking';
import { applyScenarios } from '../scenarios';
import { DATABASE_TEST_TIMEOUT_MS } from '../timeouts';
import { alertsTrackingTelegramLot2Validation } from './alerts-tracking-telegram-lot2-validation';

import type { Database } from '@/lib/db';
import type { TrackedCase } from '@/lib/tracking';

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const AT = toEpochMs(Date.UTC(2026, 10, 20, 17, 0));
const P06 = leaguePlayerId('p06');
const P08 = leaguePlayerId('p08');
// The 19:30 US Eastern tip-offs of the first seven games of team 1 in 2024-25, a round every
// three days from 22 October, summer time until the fifth, on 3 November; and that of the first
// game of team 4 in 2025-26, on 21 October 2025.
const START = {
  testingSet: toEpochMs(Date.UTC(2024, 9, 22, 23, 30)),
  lateForecast: toEpochMs(Date.UTC(2024, 9, 25, 23, 30)),
  recordedAfterTipOff: toEpochMs(Date.UTC(2024, 9, 28, 23, 30)),
  excludedAfterTipOff: toEpochMs(Date.UTC(2024, 9, 31, 23, 30)),
  replacedGame: toEpochMs(Date.UTC(2024, 10, 4, 0, 30)),
  measuredGameChanged: toEpochMs(Date.UTC(2024, 10, 7, 0, 30)),
  reinstatedAfterTipOff: toEpochMs(Date.UTC(2024, 10, 10, 0, 30)),
};
// The digits that a computed index or gap is compared to, beyond the error of a float.
const DIGITS = 1e6;
/** `value` rounded to the millionth. */
function rounded(value: number): number {
  return Math.round(value * DIGITS) / DIGITS;
}
const TEAM_FOUR_TIP_OFF = toEpochMs(Date.UTC(2025, 9, 21, 23, 30));
const PROFILE_FORECAST = {
  source: 'player_profile',
  level: 'possible',
  direction: 'increase',
  announcedMeanGap: 0.42,
  caseCount: 7,
  profileConfidence: 'medium',
};
/** The direction of a tracked case's frozen or late forecast, null without one. */
function directionOf(tracked: TrackedCase) {
  return tracked.forecast === null || tracked.forecast.state === 'none'
    ? null
    : tracked.forecast.forecast.direction;
}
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

    it('[SUI-06] [SUI-17] [SUI-24] [SUI-25] [CL-SUI-02] [CL-SUI-19] loads tracked cases in the testing set, with a late forecast, recorded after tip-off and touched by post-tip-off decisions, one of them twice', async () => {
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
        {
          status: 'measured',
          measuredGame: { scheduledStartAt: START.reinstatedAfterTipOff },
          category: 'confirmed',
          decisions: [
            {
              kind: 'case_excluded',
              effect: 'exit',
              decidedAt: START.reinstatedAfterTipOff + 2 * DAY_MS,
              replacedGameStartAt: null,
              isPostTipOff: true,
            },
            {
              kind: 'case_reinstated',
              effect: 'entry',
              playerEventId: null,
              decidedAt: START.reinstatedAfterTipOff + DAY_MS,
              replacedGameStartAt: null,
              isPostTipOff: true,
            },
          ],
        },
      ]);
    });

    it('[SUI-22] stores each case’s category as the engine gives it from its forecast and its final gap, on the case and in its history', async () => {
      await seedTable();

      const followed = await trackedCasesOfPlayer(db, P06);
      const gaps = await db
        .select({ gap: cases.normalizedGap })
        .from(cases)
        .where(eq(cases.playerId, P06))
        .orderBy(asc(cases.id));
      expect(gaps.map(({ gap }) => gap)).toStrictEqual([0.5, -0.5, 0.5, 0.1, 0.5, 0.5]);
      const categories = [
        'confirmed',
        'refuted',
        'no_forecast',
        'neutral',
        'confirmed',
        'confirmed',
      ];
      expect(followed.map(({ category }) => category)).toStrictEqual(categories);
      expect(
        followed.map((tracked, index) =>
          caseCategory(directionOf(tracked), gaps[index]?.gap ?? NaN, DEFAULT_PARAMS),
        ),
      ).toStrictEqual(categories);
      expect(
        followed.map(({ categoryHistory }) =>
          categoryHistory.map(({ category, normalizedGap }) => ({ category, normalizedGap })),
        ),
      ).toStrictEqual(
        categories.map((category, index) => [{ category, normalizedGap: gaps[index]?.gap }]),
      );
    });

    it('[SUI-17] [CL-SUI-10] leaves a case standing by each effect, the reinstated one by its entry, recorded after its exit though decided a day before it', async () => {
      await seedTable();

      const followed = await trackedCasesOfPlayer(db, P06);
      expect(
        followed.map((tracked) =>
          decisionStanding({
            decisions: tracked.decisions,
            allEventsDismissedAt: null,
            measuredGameStartAt: tracked.measuredGame?.scheduledStartAt ?? null,
            expectedGameStartAt: tracked.expectedGame?.scheduledStartAt ?? null,
          }),
        ),
      ).toStrictEqual([
        'untouched',
        'untouched',
        'untouched',
        'exit',
        'measured_game_change',
        'entry',
      ]);
      const reinstated = followed.at(-1);
      await expect(trackedCase(db, reinstated?.caseId ?? 0)).resolves.toStrictEqual(reinstated);
    });

    it('[SEN-11] [SEN-17] gives an excluded case its manual exclusion and the criterion that names it, so that the general trend loads after the table', async () => {
      const names = ['validation-table', 'general-trend-with-history'];
      await expect(applyScenarios(db, names)).resolves.toStrictEqual({ ok: true, value: names });

      const decided = await db
        .select({
          id: caseManualDecisions.id,
          caseId: caseManualDecisions.caseId,
          kind: caseManualDecisions.kind,
          decidedAt: caseManualDecisions.decidedAt,
          decisionGameId: caseManualDecisions.measuredGameId,
          status: cases.status,
          withoutDecision: cases.statusWithoutDecision,
          measuredGameId: cases.measuredGameId,
        })
        .from(caseManualDecisions)
        .innerJoin(cases, eq(cases.id, caseManualDecisions.caseId))
        .orderBy(asc(caseManualDecisions.id));
      const [exclusion, reverted] = decided;
      await expect(
        db
          .select({
            criterion: caseTriggeredCriteria.criterion,
            condition: caseTriggeredCriteria.condition,
            triggeringValues: caseTriggeredCriteria.triggeringValues,
          })
          .from(caseTriggeredCriteria)
          .where(eq(caseTriggeredCriteria.caseId, exclusion?.caseId ?? 0)),
      ).resolves.toStrictEqual([
        { criterion: 'manual', condition: null, triggeringValues: { decisionId: exclusion?.id } },
      ]);
      await expect(
        db
          .select({
            kind: caseManualDecisions.kind,
            exclusionReason: caseManualDecisions.exclusionReason,
            reinstatementReason: caseManualDecisions.reinstatementReason,
            previousStatus: caseManualDecisions.previousStatus,
            decidedAt: caseManualDecisions.decidedAt,
          })
          .from(caseManualDecisions)
          .orderBy(asc(caseManualDecisions.id)),
      ).resolves.toStrictEqual([
        {
          kind: 'exclude',
          exclusionReason: 'unusual_stakes',
          reinstatementReason: null,
          previousStatus: 'measured',
          decidedAt: new Date(START.excludedAfterTipOff + DAY_MS),
        },
        {
          kind: 'exclude',
          exclusionReason: 'unusual_stakes',
          reinstatementReason: null,
          previousStatus: 'measured',
          decidedAt: new Date(START.reinstatedAfterTipOff + 2 * DAY_MS),
        },
        {
          kind: 'reinstate',
          exclusionReason: null,
          reinstatementReason: 'incorrect_context_indication',
          previousStatus: 'excluded',
          decidedAt: new Date(START.reinstatedAfterTipOff + DAY_MS),
        },
      ]);
      const [excludedGame, reinstatedGame] = await Promise.all([
        teamOneGameOn(db, '2024-10-31'),
        teamOneGameOn(db, '2024-11-09'),
      ]);
      const reinstatedCase = {
        caseId: reverted?.caseId,
        status: 'measured',
        withoutDecision: 'measured',
        measuredGameId: reinstatedGame.gameId,
        decisionGameId: reinstatedGame.gameId,
      };
      expect(decided).toMatchObject([
        {
          caseId: exclusion?.caseId,
          status: 'excluded',
          withoutDecision: 'measured',
          measuredGameId: excludedGame.gameId,
          decisionGameId: excludedGame.gameId,
        },
        reinstatedCase,
        reinstatedCase,
      ]);
      // The engine applies a decision to a case only on the game it was made on (CL-SEN-12): each
      // stored status is the one that the case's decisions give its status without decision.
      const ruling = (caseId: number | undefined) => {
        const own = decided.filter((decision) => decision.caseId === caseId);
        return applyManualDecisions(
          {
            status: own[0]?.withoutDecision ?? 'not_measurable',
            measuredGameId: own[0]?.measuredGameId ?? null,
          },
          own.map(({ id, kind, decidedAt, decisionGameId }) => ({
            id,
            kind,
            decidedAt: toEpochMs(decidedAt.getTime()),
            measuredGameId: decisionGameId,
          })),
        );
      };
      expect(ruling(exclusion?.caseId)).toMatchObject({
        status: 'excluded',
        decision: { id: exclusion?.id, kind: 'exclude' },
      });
      expect(ruling(reverted?.caseId)).toMatchObject({
        status: 'measured',
        decision: { id: decided[2]?.id, kind: 'reinstate' },
      });
    });

    it('[CL-SUI-19] measures each case at its game, a final gap over a final baseline, dated at its detected event’s publication, the one whose game moved by its corrected reference date', async () => {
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
        computedAt: new Date(game.scheduledStartAt + DAY_MS),
      });
      expect(measured?.performanceIndex).toBeCloseTo(13.95);
      // Each case created when its event became public, the day before its game but for the one
      // recorded two hours after tip-off, and dated then but for two: the one recorded after
      // tip-off, dated the day before its game, and the one whose game moved, its reference date
      // corrected half an hour into the game it replaced, which made his next game the measured one.
      const created = [
        START.testingSet - DAY_MS,
        START.lateForecast - DAY_MS,
        START.recordedAfterTipOff + 2 * HOUR_MS,
        START.excludedAfterTipOff - DAY_MS,
        START.replacedGame - DAY_MS,
        START.reinstatedAfterTipOff - DAY_MS,
      ];
      const references = created
        .with(2, START.recordedAfterTipOff - DAY_MS)
        .with(4, START.replacedGame + HOUR_MS / 2);
      await expect(
        db
          .select({
            referenceInstantAt: cases.referenceInstantAt,
            createdAt: cases.createdAt,
            origin: events.origin,
            referenceAt: events.referenceAt,
            eventCreatedAt: events.createdAt,
          })
          .from(cases)
          .innerJoin(events, eq(events.caseId, cases.id))
          .where(eq(cases.playerId, P06))
          .orderBy(asc(cases.id)),
      ).resolves.toStrictEqual(
        created.map((at, index) => ({
          referenceInstantAt: new Date(references[index] ?? NaN),
          createdAt: new Date(at),
          origin: 'detected',
          referenceAt: new Date(references[index] ?? NaN),
          eventCreatedAt: new Date(at),
        })),
      );
      await expect(
        db
          .select({ status: cases.statusWithoutDecision })
          .from(cases)
          .where(eq(cases.status, 'excluded')),
      ).resolves.toStrictEqual([{ status: 'measured' }]);
    });

    it('[SEN-08] gives each case the performance index whose gap over its baseline it stores', async () => {
      await seedTable();

      const measures = await db
        .select({
          index: cases.performanceIndex,
          mean: cases.baselineMean,
          standardDeviation: cases.baselineStandardDeviation,
          gap: cases.normalizedGap,
        })
        .from(cases)
        .where(eq(cases.playerId, P06))
        .orderBy(asc(cases.id));
      expect(measures.map(({ index }) => rounded(index ?? NaN))).toStrictEqual([
        13.95, 10.85, 13.95, 12.71, 13.95, 13.95,
      ]);
      expect(
        measures.map(({ index, mean, standardDeviation }) =>
          rounded(
            gapOver(index ?? NaN, {
              status: 'final',
              mean: mean ?? NaN,
              standardDeviation: standardDeviation ?? NaN,
            }).normalizedGap,
          ),
        ),
      ).toStrictEqual([0.5, -0.5, 0.5, 0.1, 0.5, 0.5]);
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

      await expect(db.$count(cases, inArray(cases.playerId, [P06, P08]))).resolves.toBe(7);
      await expect(db.$count(trackedCaseDecisions)).resolves.toBe(4);
      await expect(db.$count(caseManualDecisions)).resolves.toBe(3);
      await expect(db.$count(caseTriggeredCriteria)).resolves.toBe(1);
    });
  },
);
