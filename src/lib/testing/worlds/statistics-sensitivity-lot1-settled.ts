// The registered scenarios of statistics and sensitivity, Lot 1, each a fixed point of the
// scheduled tasks: the rows of statistics-sensitivity-lot1.ts as a finished statistics
// update and a recalculation leave them.
import { and, eq, isNotNull } from 'drizzle-orm';

import { cases, events, verdictHistoryEntries } from '@/lib/db';
import { now, toIsoDate } from '@/lib/time';
import measuredBirthday from '@data/fixtures/testing/measured-birthday.json';

import { insertTrend, insertVerdictChange } from '../factories/profiles';
import { BIRTHDAY, MEDIA_STORM } from '../factories/taxonomy';
import { settleCalculations, withSettledStatistics } from '../settled-statistics';
import {
  birthdayOnNextGameDay,
  COMPLETED_AT,
  insertExcludedCase,
  insertGamelessCase,
  PARAMS_BEFORE,
  teamGameId,
  UNCOVERED_DAY,
} from './statistics-sensitivity-lot1';

import type { CalculationSubject } from '../factories/profiles';
import type { ProfiledPlayer, World } from '../scenarios';
import type { WorldBase } from './statistics-sensitivity-lot1';
import type { Database } from '@/lib/db';

// A media storm of the eve of his team's game of 10 November 2026, which the fake source
// serves scheduled at every clock: his case awaits its statistics whenever a pass runs.
const AWAITING_DAY = toIsoDate('2026-11-09');
const AWAITED_GAME_DAY = toIsoDate('2026-11-10');
// The playing time threshold of that game, the minimum one.
const PLAYING_TIME_THRESHOLD_MINUTES = 15;
// What a recalculation measures at his birthday game once its box score is stored: a
// complete line, and six other games of the season, fewer than the nine of the minimum
// baseline size, since he played seven when the fake league stops (STA-19, CL-SEN-05). The
// baseline is insufficient, no longer building up: the regular season is over once the day
// of the play-in game, 19 November 2026, has come (STA-22).
const MEASURED_BIRTHDAY = {
  status: 'not_measurable',
  statusReason: 'insufficient_baseline',
  baselinePhase: 'regular_season',
  baselineStatus: 'insufficient',
  ...measuredBirthday,
} as const;

/** The birthday game of the first invented player, played: its case as a recalculation leaves it, unless one did. */
async function playedBirthday(db: Database): Promise<void> {
  const { player, tracked } = await birthdayOnNextGameDay(db);
  if (tracked.status !== 'awaiting_game') {
    return;
  }
  await db
    .update(cases)
    .set({ ...MEASURED_BIRTHDAY, computedAt: new Date(now()) })
    .where(eq(cases.id, tracked.id));
  await settleCalculations(db, { playerId: player.id, eventTypeId: BIRTHDAY });
}

/** The change of the verdict of `subject` by the parameter change of 1 July 2025, from a possible increase to inconclusive (SEN-37). */
async function changeVerdict(db: Database, subject: CalculationSubject): Promise<void> {
  await insertVerdictChange(db, {
    subject,
    paramsBefore: PARAMS_BEFORE,
    cause: 'parameter_change',
    changedAt: COMPLETED_AT,
  });
}

/**
 * The profiled player's cases of every status, as `playerWithEveryStatus` writes them but
 * for the one that awaits its game, which stays so after any pass, his calculations and
 * the change of his default profile. Recognizes that it ran by its excluded storm.
 */
async function everyStatus(db: Database, profiled: ProfiledPlayer): Promise<void> {
  const playerId = profiled.player.id;
  await playedBirthday(db);
  const stakes = and(eq(events.playerId, playerId), eq(events.gameStakes, 'high'));
  if ((await db.$count(events, stakes)) > 0) {
    return;
  }
  await insertExcludedCase(db, profiled);
  await insertGamelessCase(db, profiled, {
    day: UNCOVERED_DAY,
    status: 'not_measurable',
    statusReason: 'season_not_covered',
  });
  await insertGamelessCase(db, profiled, {
    day: AWAITING_DAY,
    status: 'awaiting_game',
    statusReason: 'statistics_pending',
    measuredGameId: await teamGameId(db, AWAITED_GAME_DAY),
    playingTimeThresholdMinutes: PLAYING_TIME_THRESHOLD_MINUTES,
    teamGamesMissedBefore: 0,
  });
  const scope = { playerId, eventTypeId: MEDIA_STORM, effectiveAt: COMPLETED_AT };
  const { profileId } = await settleCalculations(db, scope);
  await changeVerdict(db, { profileId });
}

/**
 * The world of statistics and sensitivity, Lot 1, built on `base`, the profiled player of
 * the testing module, which `scenarios.ts` passes it (SEN-05, SEN-19, SEN-28, SEN-37):
 * `birthday-on-next-game-day`, `player-with-cases-of-every-status`, which applies it, and
 * `general-trend-with-history`, which applies the latter. Each leaves the statistics, the
 * cases and the calculations as a pass of the scheduled tasks leaves them, so that no pass
 * changes them. A scenario already applied leaves its rows as they are, so that scenarios
 * combine.
 */
export function statisticsSensitivityLot1(base: WorldBase): World {
  const withEveryStatus = async (db: Database) => everyStatus(db, await base.profiledPlayer(db));
  return {
    'birthday-on-next-game-day': withSettledStatistics(playedBirthday),
    'player-with-cases-of-every-status': withSettledStatistics(withEveryStatus),
    'general-trend-with-history': withSettledStatistics(async (db) => {
      await withEveryStatus(db);
      const { generalTrendId } = verdictHistoryEntries;
      if ((await db.$count(verdictHistoryEntries, isNotNull(generalTrendId))) > 0) {
        return;
      }
      const trend = await insertTrend(db, { eventTypeId: MEDIA_STORM });
      await changeVerdict(db, { trendId: trend.id });
    }),
  };
}
