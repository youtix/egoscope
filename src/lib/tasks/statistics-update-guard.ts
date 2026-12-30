// The ready guard of the daily statistics update (module map §4 `statistics-update`; STA-32,
// CL-TRV-23), which binds the probe and the check of `games` to the configured source, and
// what a run reads of `task_runs`: its competition day, and the runs before it.
import { and, desc, eq, gte, lt, ne, notInArray } from 'drizzle-orm';

import { games, taskRuns } from '@/lib/db';
import { competitionDayOf, publicationProbe, refreshReadiness } from '@/lib/games';
import { getParams } from '@/lib/params';
import { statsSource } from '@/lib/stats-source';
import { toEpochMs, toIsoDate } from '@/lib/time';

import type { Database, Transaction } from '@/lib/db';
import type { RecentRun } from '@/lib/games';
import type { ReadyGuard } from '@/lib/scheduler';
import type { IsoDate } from '@/lib/time';

// A game that was played, or will be, on its day: the others make no day with games (STA-32).
const PLAYED = notInArray(games.status, ['postponed', 'canceled']);

/** A run of the update, and the competition day that it judges. */
export type JudgedRun = Readonly<{ runId: number; competitionDay: IsoDate }>;

/**
 * The calls of the update's ready guard (CL-TRV-23, STA-32): the database-free probe of a
 * tick and the check of a database pass, both on the configured source. Without a source
 * both let the run go at once, so that the handler ends it as failed, as the other tasks of
 * the source do, instead of a wait that nothing could end before the cut-off.
 */
export const statisticsUpdateGuard: Pick<ReadyGuard, 'call' | 'check'> = {
  /** The probe of a tick, which opens no database. */
  call: async (probe, at) => {
    const access = statsSource();
    return access.ok ? publicationProbe(access.source)(probe, at) : { found: true };
  },
  /** The check of a pass, for the run that waits. */
  check: async (db, run, at) => {
    const access = statsSource();
    return access.ok ? refreshReadiness(access.source)(db, run, at) : { ready: true };
  },
};

/**
 * The competition day that the run `runId` judges (STA-32, CL-TRV-23, TRV-30): the one that
 * its row holds, which a resumed run keeps from the run it resumes even when it is due
 * later, otherwise that of its due instant.
 */
export async function competitionDayOfRun(
  db: Database | Transaction,
  runId: number,
): Promise<IsoDate> {
  const [run] = await db
    .select({ dueAt: taskRuns.dueAt, competitionDayOn: taskRuns.competitionDayOn })
    .from(taskRuns)
    .where(eq(taskRuns.id, runId));
  if (run === undefined) {
    throw new Error(`The statistics update has no run ${String(runId)}.`);
  }
  return run.competitionDayOn === null
    ? competitionDayOf(toEpochMs(run.dueAt.getTime()))
    : toIsoDate(run.competitionDayOn);
}

/**
 * The first competition day whose runs can count toward the series of late days that ends
 * with `day` (CL-TRV-23): with `scheduler.statsLateDaysBeforeIncident` at N, the (N−1)th
 * latest day with games before `day`, or the earliest one when there are fewer, which no
 * number of days without games between them moves; `day` itself when N is 1 or no earlier
 * day has games, since no earlier run then counts.
 */
async function seriesStart(db: Database, day: IsoDate): Promise<IsoDate> {
  const params = await getParams(db);
  const earlierDays = params.get('scheduler.statsLateDaysBeforeIncident') - 1;
  const days = await db
    .selectDistinct({ on: games.gameDayOn })
    .from(games)
    .where(and(lt(games.gameDayOn, day), PLAYED))
    .orderBy(desc(games.gameDayOn))
    .limit(earlierDays);
  const first = days.at(-1);
  return first === undefined ? day : toIsoDate(first.on);
}

/**
 * The runs of the update other than `run`, newest first, from the first competition day that
 * the series of late days can reach (CL-TRV-23): bounded by days and never by a number of
 * rows, which the manual runs and the runs after days without games would fill.
 */
export async function recentRunsOf(db: Database, run: JudgedRun): Promise<readonly RecentRun[]> {
  const from = await seriesStart(db, run.competitionDay);
  const rows = await db
    .select({
      competitionDayOn: taskRuns.competitionDayOn,
      trigger: taskRuns.trigger,
      result: taskRuns.result,
    })
    .from(taskRuns)
    // Only the runs of the update hold a competition day, as the table checks.
    .where(and(ne(taskRuns.id, run.runId), gte(taskRuns.competitionDayOn, from)))
    .orderBy(desc(taskRuns.startedAt), desc(taskRuns.id));
  return rows.map(({ competitionDayOn, ...row }) => ({
    ...row,
    competitionDayOn: competitionDayOn === null ? null : toIsoDate(competitionDayOn),
  }));
}
