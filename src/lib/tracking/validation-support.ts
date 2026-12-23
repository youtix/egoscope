// What the tests of the validation table and of its input share (validation-table.test.ts,
// validation-input.test.ts): the stored columns of a measured case, of a frozen or late forecast
// and of a dismissed event. Never re-exported by index.ts; production code never imports it.

import type { cases, events, trackedCases } from '@/lib/db';
import type { Forecast } from '@/lib/stats-engine';
import type { EpochMs } from '@/lib/time';

/** A game that a case is measured on. */
export type Game = Readonly<{ gameId: number; scheduledStartAt: EpochMs }>;

// A final baseline of nine games of mean 12.4 and deviation 3.1 (SEN-09), and what PROFILE announces.
const BASELINE_MEAN = 12.4;
const BASELINE_DEVIATION = 3.1;
const BASELINE_GAMES = 9;
const PROFILE_MEAN_GAP = 0.8;
const PROFILE_CASES = 6;

/** The forecast of a player's probable profile: an increase, of 0.8 on average over six cases. */
export const PROFILE: Forecast = {
  source: 'player_profile',
  level: 'probable',
  direction: 'increase',
  announcedMeanGap: PROFILE_MEAN_GAP,
  caseCount: PROFILE_CASES,
  profileConfidence: 'medium',
};

/** The columns of a case measured at `game` with the final `gap`, over a final baseline (SEN-09). */
export function measuredColumns(game: Game, gap: number): Partial<typeof cases.$inferInsert> {
  return {
    status: 'measured',
    statusReason: null,
    measuredGameId: game.gameId,
    performanceIndex: BASELINE_MEAN + gap * BASELINE_DEVIATION,
    baselineSeason: '2026-27',
    baselinePhase: 'regular_season',
    baselineGameCount: BASELINE_GAMES,
    baselineMean: BASELINE_MEAN,
    baselineStandardDeviation: BASELINE_DEVIATION,
    baselineStatus: 'final',
    baselineIsPartial: false,
    normalizedGap: gap,
    gapStatus: 'final',
  };
}

/** The columns of a tracked case that hold its frozen or late forecast, chosen at `at` (SUI-10). */
export function freezeOf(
  state: 'frozen' | 'late',
  forecast: Forecast,
  at: EpochMs,
): Partial<typeof trackedCases.$inferInsert> {
  return {
    forecastState: state,
    forecastSource: forecast.source,
    forecastLevel: forecast.level,
    forecastDirection: forecast.direction,
    announcedMeanGap: forecast.announcedMeanGap,
    forecastCaseCount: forecast.caseCount,
    forecastProfileConfidence: forecast.profileConfidence,
    forecastFrozenAt: new Date(at),
  };
}

/** The columns of a detected event dismissed at `at` (CL-DET-09). */
export function dismissedAt(at: number): Partial<typeof events.$inferInsert> {
  return {
    detectedStatus: 'dismissed',
    dismissalReason: 'not_an_event',
    dismissedAt: new Date(at),
  };
}
