// The postponement of an occurrence that waits for another run of its task (TRV-28,
// CL-TRV-07): journaled once per occurrence, whichever run it waits for and whichever pass
// meets it.
import { and, eq, sql } from 'drizzle-orm';

import { journalEntries } from '@/lib/db';
import { record } from '@/lib/journal';

import { nextOccurrence, sinceOf } from './due';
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

/** Whether `run` had ended when the occurrence due at `dueAt` came: it held nothing back. */
const hasEndedBy = (run: RunRow, dueAt: EpochMs) =>
  run.finishedAt !== null && epochOf(run.finishedAt) <= dueAt;

/**
 * Journals that the occurrence of the task due at `dueAt` waits for `holder`, another run of
 * the task that goes before it, once per occurrence, whichever pass meets it and whichever run
 * it waits for: once the occurrence has come, unless `holder` stands for it or had ended when
 * it came. The occurrence starts once that run ends (TRV-28, CL-TRV-07).
 */
export async function postpone(moment: Moment, dueAt: EpochMs, holder: RunRow): Promise<void> {
  const { task, context } = moment;
  if (dueAt > context.at || doesStandFor(holder, dueAt) || hasEndedBy(holder, dueAt)) {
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
