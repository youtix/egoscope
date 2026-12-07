// The postponement of an occurrence that waits for another run of its task (TRV-28,
// CL-TRV-07): journaled once per occurrence, whichever run it waits for and whichever pass
// meets it.
import { and, eq, sql } from 'drizzle-orm';

import { journalEntries } from '@/lib/db';
import { record } from '@/lib/journal';

import { catchUpMissOf } from './catch-up';
import { nextOccurrence, sinceOf } from './due';
import { epochOf } from './runs';

import type { DueContext } from './due';
import type { RunRow, TaskState } from './runs';
import type { ScheduledTask } from './types';
import type { EpochMs } from '@/lib/time';

/** What a task's turn in a pass knows of it now: the task, its runs and the moment. */
type Moment = Readonly<{ task: ScheduledTask; state: TaskState; context: DueContext }>;

/**
 * An occurrence that another run of its task may hold back: its due instant, and the moment
 * from which its run is due, that instant or, for the catch-up run, the moment the occurrence
 * was missed (CL-TRV-08).
 */
type Held = Readonly<{ dueAt: EpochMs; dueSince: EpochMs }>;

/**
 * Whether `run` stands for the occurrence due at `dueAt`: a scheduled run stands for the
 * occurrence it is due for and the earlier ones, an on-demand run for none, since it never
 * replaces the next scheduled run (TRV-33).
 */
const doesStandFor = (run: RunRow, dueAt: EpochMs) =>
  run.trigger === 'scheduled' && dueAt <= epochOf(run.dueAt);

/** Whether `run` had ended by `at`, when the run it would hold back became due. */
const hasEndedBy = (run: RunRow, at: EpochMs) =>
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
 * The occurrences that the task's scheduled run, starting now and due at `dueAt`, stands for
 * and may have waited for, the latest first, each with the moment from which it was due: the
 * occurrence at `dueAt`, from that instant; for the catch-up run, its missed occurrence, from
 * the moment it was missed, since the catch-up run is due at once from then, and instead of it
 * when the catch-up run is due at that occurrence (TRV-31, CL-TRV-08).
 */
function heldBy(moment: Moment, dueAt: EpochMs): readonly Held[] {
  const miss = catchUpMissOf(moment.task, moment.state, moment.context.params);
  if (miss === null) {
    return [{ dueAt, dueSince: dueAt }];
  }
  const missed = { dueAt: miss.dueAt, dueSince: miss.missedAt };
  return miss.dueAt < dueAt ? [{ dueAt, dueSince: dueAt }, missed] : [missed];
}

/**
 * Journals as postponed the latest occurrence that the task's scheduled run, starting now and
 * due at `dueAt`, stands for, when the task's last run had not ended once that occurrence was
 * due, in this pass or an earlier one: at the occurrence, or, for the catch-up run's missed
 * occurrence, once it was missed. The run waited for that run's end; an occurrence that came
 * after that run ended waited for none (TRV-28, TRV-31, CL-TRV-07, CL-TRV-08).
 */
export async function postponeScheduled(moment: Moment, dueAt: EpochMs): Promise<void> {
  const holder = moment.state.latest;
  if (holder === null) {
    return;
  }
  const held = heldBy(moment, dueAt).find((one) => !hasEndedBy(holder, one.dueSince));
  if (held !== undefined) {
    await postpone(moment, held.dueAt, holder);
  }
}
