// The daily statistics update as the status screen and the home screen read it (module map
// §2.4, games; CL-TRV-23, IHM-19): the values of its status lines and the instant of its last
// update. Split from daily-update.ts, whose runs it reads; the texts are the screens' own.
import { and, desc, eq, inArray, isNotNull, max, sql } from 'drizzle-orm';

import { taskRuns } from '@/lib/db';
import { getParams } from '@/lib/params';
import { addDays, localOccurrenceInstant, toEpochMs, userDay } from '@/lib/time';

import { nextProbeAt, storedPublication } from './daily-timing';
import { instant } from './stored-schedule';

import type { Database, Transaction } from '@/lib/db';
import type { EpochMs } from '@/lib/time';

/**
 * The values of the update's status line (CL-TRV-23): while it waits, the last refresh seen,
 * the probes made, the next probe and the cut-off; once a run ended "source late", the last
 * refresh and the next attempt, at the first start time after the run started.
 */
export type DailyUpdateState =
  | Readonly<{
      kind: 'waiting';
      lastRefreshAt: EpochMs | null;
      probes: number;
      nextProbeAt: EpochMs;
      cutoffAt: EpochMs;
    }>
  | Readonly<{ kind: 'late'; lastRefreshAt: EpochMs | null; nextAttemptAt: EpochMs }>;

const MINUTE_MS = 60_000;
const UPDATE = eq(taskRuns.taskKey, 'statistics-update');
// The columns of a run that the status line reads; its start is known, since it started.
const STATUS_COLUMNS = {
  trigger: taskRuns.trigger,
  dueAt: taskRuns.dueAt,
  startedAt: sql<Date>`${taskRuns.startedAt}`.mapWith(taskRuns.startedAt),
  progressAt: taskRuns.progressAt,
  result: taskRuns.result,
  probeCount: taskRuns.probeCount,
  lastRefreshSeenAt: taskRuns.lastRefreshSeenAt,
};

/** A run of the update that started, as its status line reads it. */
type StartedRun = Readonly<
  Pick<
    typeof taskRuns.$inferSelect,
    'trigger' | 'dueAt' | 'progressAt' | 'result' | 'probeCount' | 'lastRefreshSeenAt'
  > & { startedAt: Date }
>;

/** The later of two instants that may be unknown. */
const later = (left: EpochMs | null, right: EpochMs | null): EpochMs | null =>
  left === null || right === null ? (left ?? right) : toEpochMs(Math.max(left, right));

/** Whether `run` waits in its ready guard: scheduled, its work not begun (CL-TRV-23). */
const isWaitingRun = (run: StartedRun): boolean =>
  run.trigger === 'scheduled' && run.progressAt === null && run.result === null;

/** The latest run of the update that started, or none. */
async function latestStarted(db: Database | Transaction): Promise<StartedRun | undefined> {
  const [run] = await db
    .select(STATUS_COLUMNS)
    .from(taskRuns)
    .where(and(UPDATE, isNotNull(taskRuns.startedAt)))
    .orderBy(desc(taskRuns.startedAt), desc(taskRuns.id))
    .limit(1);
  return run;
}

/** The last refresh instant that `run` saw, or none. */
const seenOf = ({ lastRefreshSeenAt: seen }: StartedRun): EpochMs | null =>
  seen === null ? null : instant(seen);

/**
 * The first instant after the start of `run` at which the clock reads `time` in `timeZone`:
 * the same day's when it was still to come, otherwise the next day's (CL-TRV-23, CL-TRV-30).
 */
function nextLocalTimeAfter(run: StartedRun, time: string, timeZone: string): EpochMs {
  const at = instant(run.startedAt);
  const day = userDay(at, timeZone);
  const sameDay = localOccurrenceInstant(day, time, timeZone);
  return sameDay > at ? sameDay : localOccurrenceInstant(addDays(day, 1), time, timeZone);
}

/**
 * The values of the update's status line at `at` in the owner's `timeZone` (CL-TRV-23): from
 * its latest run that started, when it waits for the refresh or ended "source late"; null
 * otherwise. Its next probe is on the grid of the last read of the publication, or of the due
 * instant before any read. After "source late" the next attempt is the first start time after
 * the run started: the next day's for the day's run, the same day's for a manual run started
 * before it (CL-TRV-30, point 2).
 */
export async function dailyUpdateState(
  db: Database | Transaction,
  { at, timeZone }: Readonly<{ at: EpochMs; timeZone: string }>,
): Promise<DailyUpdateState | null> {
  const run = await latestStarted(db);
  if (run === undefined || (!isWaitingRun(run) && run.result !== 'source_late')) {
    return null;
  }
  const params = await getParams(db);
  const stored = await storedPublication(db);
  const lastRefreshAt = later(seenOf(run), stored.refreshedAt);
  if (!isWaitingRun(run)) {
    const start = params.get('scheduler.statsUpdateTime');
    return { kind: 'late', lastRefreshAt, nextAttemptAt: nextLocalTimeAfter(run, start, timeZone) };
  }
  const dueDay = userDay(instant(run.dueAt), timeZone);
  const cutoff = params.get('scheduler.statsUpdateCutoff');
  const intervalMs = params.get('scheduler.statsProbeIntervalMinutes') * MINUTE_MS;
  const readAt = stored.readAt ?? instant(run.dueAt);
  return {
    kind: 'waiting',
    lastRefreshAt,
    probes: run.probeCount ?? 0,
    nextProbeAt: nextProbeAt(readAt, at, intervalMs),
    cutoffAt: localOccurrenceInstant(dueDay, cutoff, timeZone),
  };
}

/**
 * The instant of the last statistics update for the home screen (IHM-19, CL-TRV-23): the last
 * refresh of the source whose data a run fetched, one that ended "succeeded" or "source late";
 * null before any.
 */
export async function lastUpdateAt(db: Database | Transaction): Promise<EpochMs | null> {
  const [row] = await db
    .select({ at: max(taskRuns.lastRefreshSeenAt) })
    .from(taskRuns)
    .where(and(UPDATE, inArray(taskRuns.result, ['succeeded', 'source_late'])));
  return row === undefined || row.at === null ? null : instant(row.at);
}
