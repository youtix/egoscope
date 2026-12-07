// The postponement of an occurrence that waits for another run of its task (TRV-28,
// CL-TRV-07): journaled once per occurrence, whichever run it waits for and whichever pass
// meets it.
import { and, eq, sql } from 'drizzle-orm';

import { journalEntries } from '@/lib/db';
import { record } from '@/lib/journal';
import { toEpochMs } from '@/lib/time';

import { catchUpMissOf } from './catch-up';
import { nextOccurrence, sinceOf } from './due';
import { latestTimedAtOrBefore } from './occurrences';
import { epochOf } from './runs';

import type { DueContext } from './due';
import type { RunRow, TaskState } from './runs';
import type { ScheduledTask } from './types';
import type { EpochMs } from '@/lib/time';

/** What a task's turn in a pass knows of it now: the task, its runs and the moment. */
type Moment = Readonly<{ task: ScheduledTask; state: TaskState; context: DueContext }>;

/**
 * Whether `run` stands for the occurrence due at `dueAt`: a scheduled run stands for the
 * occurrence it is due for and the earlier ones, an on-demand run for none, since it never
 * replaces the next scheduled run (TRV-33).
 */
const doesStandFor = (run: RunRow, dueAt: EpochMs) =>
  run.trigger === 'scheduled' && dueAt <= epochOf(run.dueAt);

/** Whether `run` had ended by `at`, when the run it would hold back became due. */
const hasEndedBy = (run: RunRow, at: EpochMs): run is RunRow & Readonly<{ finishedAt: Date }> =>
  run.finishedAt !== null && epochOf(run.finishedAt) <= at;

/**
 * Journals that the occurrence due at `dueAt` waits for `holder`, another run of the task that
 * goes before it and had not ended when the occurrence's run became due, once per occurrence,
 * whichever pass meets it and whichever run it waits for: once the occurrence has come, unless
 * `holder` stands for it. The occurrence starts once that run ends (TRV-28, CL-TRV-07).
 */
async function postpone(moment: Moment, dueAt: EpochMs, holder: RunRow): Promise<void> {
  const { task, context } = moment;
  if (dueAt > context.at || doesStandFor(holder, dueAt)) {
    return;
  }
  const { db } = context;
  const thisPostponement = and(
    eq(journalEntries.messageKey, 'task_run_postponed'),
    sql`${journalEntries.messageParams}->>'task' = ${task.key}`,
    eq(journalEntries.occurredAt, new Date(dueAt)),
  );
  const journaled = await db
    .select({ id: journalEntries.id })
    .from(journalEntries)
    .where(thisPostponement);
  if (journaled.length > 0) {
    return;
  }
  const entry = { taskRunId: holder.id, occurredAt: dueAt, params: { task: task.key } };
  await db.transaction(async (tx) => record(tx, { messageKey: 'task_run_postponed', ...entry }));
}

/**
 * `first`, a run of the task that goes before its next scheduled run, once the occurrence that
 * it holds back is journaled as postponed: the occurrence after the task's last scheduled one,
 * when it has come (TRV-28, CL-TRV-07). `first` still runs, resumes a cut run, whose work the
 * occurrence waited for, or was asked, and holds back the occurrences that came before it
 * started as those that come while it runs.
 */
export async function holdingBack(moment: Moment, first: RunRow | null): Promise<RunRow | null> {
  if (first !== null) {
    const next = await nextOccurrence(moment.task, sinceOf(moment.state), moment.context);
    if (next !== null) {
      await postpone(moment, next.dueAt, first);
    }
  }
  return first;
}

/**
 * The latest occurrence that the task's scheduled run, starting now and due at `dueAt`, stands
 * for and that came while `holder`, the task's last run, had not ended, or null: among the
 * occurrences after the task's last scheduled one, `dueAt` itself, or, when `holder` ended
 * by then, the latest timed occurrence that came before that end (TRV-28, CL-TRV-08). A
 * chained occurrence that came while `holder` ran was journaled at the parent's pass, which
 * found `holder` running (`holdingBack`).
 */
function cameWhileHeld(moment: Moment, dueAt: EpochMs, holder: RunRow): EpochMs | null {
  const last = moment.state.lastScheduledDueAt;
  const latest = hasEndedBy(holder, dueAt)
    ? latestTimedAtOrBefore(
        moment.task.schedules,
        toEpochMs(epochOf(holder.finishedAt) - 1),
        moment.context,
      )
    : dueAt;
  return latest !== null && (last === null || latest > last) ? latest : null;
}

/**
 * Journals as postponed the latest occurrence that the task's scheduled run, starting now and
 * due at `dueAt`, stands for and that waited for the task's last run, in this pass or an
 * earlier one: one after the task's last scheduled occurrence that came before that run ended,
 * or else, for the catch-up run, its missed occurrence when that run ended after the moment it
 * was missed, from which the catch-up run is due (TRV-28, TRV-31, CL-TRV-07, CL-TRV-08). An
 * occurrence that came after that run ended, or that an earlier scheduled run already stood
 * for, waited for none; nor does one that the last run stands for, its own.
 */
export async function postponeScheduled(moment: Moment, dueAt: EpochMs): Promise<void> {
  const holder = moment.state.latest;
  if (holder === null) {
    return;
  }
  const held = cameWhileHeld(moment, dueAt, holder);
  if (held !== null) {
    await postpone(moment, held, holder);
    return;
  }
  const miss = catchUpMissOf(moment.task, moment.state, moment.context.params);
  if (miss !== null && !hasEndedBy(holder, miss.missedAt)) {
    await postpone(moment, miss.dueAt, holder);
  }
}
