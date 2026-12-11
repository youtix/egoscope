// When each task comes due (module map §1.9, §4): the next occurrence of its schedules,
// counted from its runs.
import { logger } from '@/lib/log';
import { toEpochMs } from '@/lib/time';

import { catchUpOf } from './catch-up';
import { thrownFacts } from './faults';
import { firstOccurrenceAfter, latestOccurrenceAtOrBefore, localTimesOf } from './occurrences';
import { epochOf } from './runs';

import type { TimedSchedule } from './occurrences';
import type { RunRow, TaskState } from './runs';
import type { ScheduledTask, TaskSchedule } from './types';
import type { Database } from '@/lib/db';
import type { ParamReader } from '@/lib/params';
import type { EpochMs } from '@/lib/time';
import type { TaskKey } from '@/lib/wake-plan';

/** What the due instants are computed from. */
export type DueContext = Readonly<{
  db: Database;
  at: EpochMs;
  params: ParamReader;
  timeZone: string;
  stateOf: (task: TaskKey) => TaskState;
}>;

/** An occurrence: when it is due, and for a chained one, the parent run it follows. */
type Due = Readonly<{ dueAt: EpochMs; parent: RunRow | null }>;

/**
 * From where a task's next occurrence counts: its last scheduled run's occurrence, which that
 * run stands for with every earlier one; never a run's start, which a resumption moves.
 */
type Since = Readonly<{ lastScheduledDueAt: EpochMs | null }>;

/** The parameter that holds the owner's zone, in which the timed tasks run (TRV-27). */
export const TIME_ZONE_KEY = 'display.timeZone';

const due = (dueAt: EpochMs | null, parent: RunRow | null = null): Due | null =>
  dueAt === null ? null : { dueAt, parent };

/**
 * The next occurrence of a timed schedule: the first after the last scheduled one, or,
 * once it has come, the latest that has come, which stands for every one before it
 * (CL-TRV-08); a task that never ran is due at its latest occurrence.
 */
function timedDue(schedule: TimedSchedule, since: Since, context: DueContext): Due | null {
  const local = localTimesOf(schedule, context.params);
  const { at, timeZone } = context;
  const next =
    since.lastScheduledDueAt === null
      ? null
      : firstOccurrenceAfter(since.lastScheduledDueAt, local, timeZone);
  // A next occurrence at `at` is also the latest one at or before it: `>=` gives the same.
  return due(next !== null && next > at ? next : latestOccurrenceAtOrBefore(at, local, timeZone));
}

/**
 * The last success of a parent of `after` that ended after the task's last scheduled
 * occurrence: each success is an occurrence, due at the parent's end, and the latest stands
 * for every one before it (TRV-26, CL-TRV-08). The resumption of a cut run keeps its
 * occurrence, so a success that ended before that resumption started still has its own run.
 */
function chainedDue(after: readonly TaskKey[], since: Since, context: DueContext): Due | null {
  let found: Due | null = null;
  for (const key of after) {
    const parent = context.stateOf(key).lastSuccess;
    const endedAt = parent?.finishedAt ?? null;
    const isNew =
      endedAt !== null &&
      (since.lastScheduledDueAt === null || endedAt.getTime() > since.lastScheduledDueAt);
    if (isNew && (found === null || endedAt.getTime() > found.dueAt)) {
      found = due(epochOf(endedAt), parent);
    }
  }
  return found;
}

/** A schedule whose instant the code of the task's owner computes. */
type ComputedSchedule = Extract<TaskSchedule, Readonly<{ kind: 'computed' }>>;

/**
 * The instant that the computed schedule of `task` gives at `moment`, or null when the code of
 * its owner throws, a bug or a lost connection: the error is logged, the task has no such
 * occurrence until that code answers again, and the pass goes on with the other tasks and
 * writes its plan, as for a handler or a ready guard that throws (CL-TRV-07, CL-TRV-08).
 */
export async function computedDueAt(
  task: TaskKey,
  schedule: ComputedSchedule,
  moment: Readonly<{ db: Database; at: EpochMs }>,
): Promise<EpochMs | null> {
  try {
    return await schedule.nextDueAt(moment.db, moment.at);
  } catch (error) {
    logger.error('A computed schedule threw: its task has no occurrence from it for now.', {
      task,
      ...thrownFacts(error),
    });
    return null;
  }
}

/** The occurrence of one chained or timed schedule, counted from `since`. */
function countedDue(
  schedule: Exclude<TaskSchedule, ComputedSchedule>,
  since: Since,
  context: DueContext,
): Due | null {
  return schedule.kind === 'chained'
    ? chainedDue(schedule.after, since, context)
    : timedDue(schedule, since, context);
}

/**
 * The next occurrence of `task`'s schedules counted from `since`, whatever runs now: the
 * latest of them that has come, which its run stands for with every earlier one (CL-TRV-08),
 * or else the earliest to come; following a parent run when a chained one is among them, so
 * that the chained run shares its parent's pass (TRV-26).
 */
export async function nextOccurrence(
  task: ScheduledTask,
  since: Since,
  context: DueContext,
): Promise<Due | null> {
  const dues = await Promise.all(
    task.schedules.map(async (schedule) =>
      schedule.kind === 'computed'
        ? due(await computedDueAt(task.key, schedule, context))
        : countedDue(schedule, since, context),
    ),
  );
  const found = dues.filter((one): one is Due => one !== null);
  if (found.length === 0) {
    return null;
  }
  const instants = found.map((one) => one.dueAt);
  const come = instants.filter((dueAt) => dueAt <= context.at);
  const dueAt = toEpochMs(come.length > 0 ? Math.max(...come) : Math.min(...instants));
  return { dueAt, parent: found.find((one) => one.parent !== null)?.parent ?? null };
}

/**
 * Where a task's next occurrence counts from, given its runs: its last scheduled run's
 * occurrence, on-demand runs aside, since an on-demand run never replaces the next scheduled
 * run (TRV-33).
 */
export function sinceOf(state: TaskState): Since {
  return { lastScheduledDueAt: state.lastScheduledDueAt };
}

/**
 * The occurrence that the next scheduled run of `task` is due for, given its runs: its one
 * catch-up run while one is still to start, due at once (TRV-31, CL-TRV-08), otherwise its
 * next occurrence; on-demand runs never move it (TRV-33).
 */
export async function scheduledDue(
  task: ScheduledTask,
  state: TaskState,
  context: DueContext,
): Promise<Due | null> {
  const catchUp = catchUpOf(task, state, context);
  return catchUp === null ? nextOccurrence(task, sinceOf(state), context) : due(catchUp);
}
