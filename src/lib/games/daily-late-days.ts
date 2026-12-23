// The series of late competition days of the daily statistics update, which opens and closes
// "Stats source unavailable" of the cause "not refreshed since" (CL-TRV-23, STA-37). Split
// from daily-timing.ts, whose competition day and threshold it counts the days by.

import { and, gte, lt } from 'drizzle-orm';

import { games } from '@/lib/db';
import { close, open } from '@/lib/incidents';
import { getParams } from '@/lib/params';
import { addDays, compareIsoDates, toIsoDate } from '@/lib/time';

import { PLAYED } from './daily-timing';

import type { RecentRun, RefreshFinding } from './daily-timing';
import type { Transaction } from '@/lib/db';
import type { EpochMs, IsoDate } from '@/lib/time';

/**
 * What the series of late days takes: the run's finding, whether a refresh landed past the
 * threshold of the latest day with games up to its day, its trigger, its day and the runs
 * before it.
 */
type LateDayInput = Readonly<{
  found: RefreshFinding;
  hasLanded: boolean;
  trigger: RecentRun['trigger'];
  competitionDay: IsoDate;
  recentRuns: readonly RecentRun[];
  lastRefreshAt: EpochMs | null;
  passId?: string;
}>;

const SOURCE_LATE = { kind: 'stats_source_unavailable', cause: 'source_late' } as const;

/** Whether the runs of a day with games end the series, before they add to it. */
function doesBreakSeries(runs: readonly RecentRun[]): boolean {
  return (
    runs.some(({ result }) => result === 'succeeded') ||
    runs.every(({ trigger, result }) => trigger !== 'scheduled' || result !== 'source_late')
  );
}

/** The earliest competition day of `runs` before `day`, before which nothing is known. */
function earliestBefore(day: IsoDate, runs: readonly RecentRun[]): IsoDate | undefined {
  const [oldest] = runs
    .map(({ competitionDayOn }) => competitionDayOn)
    .filter((on): on is IsoDate => on !== null && compareIsoDates(on, day) < 0)
    .toSorted(compareIsoDates);
  return oldest;
}

/**
 * How many competition days in a row were late, `day` included (CL-TRV-23): walking back
 * from the day before, a day without games neither counts nor breaks the series; a day with
 * games whose runs include a success, or no scheduled run that ended "source late", breaks
 * it; the walk ends at the earliest day of `runs`, before which nothing is known.
 */
export function lateDays(
  day: IsoDate,
  runs: readonly RecentRun[],
  playedDays: ReadonlySet<IsoDate>,
): number {
  const oldest = earliestBefore(day, runs) ?? day;
  let count = 1;
  for (let on = addDays(day, -1); compareIsoDates(on, oldest) >= 0; on = addDays(on, -1)) {
    const isPlayed = playedDays.has(on);
    if (
      isPlayed &&
      doesBreakSeries(runs.filter(({ competitionDayOn }) => competitionDayOn === on))
    ) {
      return count;
    }
    count += isPlayed ? 1 : 0;
  }
  return count;
}

/** The days from `from` to the day before `day` on which a game is played. */
async function playedDaysOf(
  tx: Transaction,
  from: IsoDate,
  day: IsoDate,
): Promise<ReadonlySet<IsoDate>> {
  const rows = await tx
    .selectDistinct({ on: games.gameDayOn })
    .from(games)
    .where(and(gte(games.gameDayOn, from), lt(games.gameDayOn, day), PLAYED));
  return new Set(rows.map(({ on }) => toIsoDate(on)));
}

/**
 * Settles the series of late competition days in the caller's transaction `tx` (CL-TRV-23,
 * STA-37): a refresh that landed past the threshold of the latest day with games, whatever
 * the trigger and after a day without games too, closes "Stats source unavailable" of the
 * cause "not refreshed since"; a scheduled run that found none opens it once
 * `scheduler.statsLateDaysBeforeIncident` days in a row were late, open since the last
 * refresh seen. Otherwise a day without games and a manual run leave the series as it is.
 */
export async function settleLateDays(tx: Transaction, input: LateDayInput): Promise<void> {
  const { found, competitionDay: day, recentRuns, lastRefreshAt } = input;
  if (input.hasLanded) {
    await close(tx, SOURCE_LATE, input.passId);
    return;
  }
  if (found === 'no_competition_day' || input.trigger === 'on_demand') {
    return;
  }
  const params = await getParams(tx);
  const from = earliestBefore(day, recentRuns) ?? day;
  const count = lateDays(day, recentRuns, await playedDaysOf(tx, from, day));
  if (count < params.get('scheduler.statsLateDaysBeforeIncident')) {
    return;
  }
  const since = lastRefreshAt === null ? {} : { since: lastRefreshAt };
  await open(tx, { ...SOURCE_LATE, ...since }, input.passId);
}
