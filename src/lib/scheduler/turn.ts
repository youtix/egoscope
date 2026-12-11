// A task's turn in a pass (TRV-26, TRV-28, TRV-30, CL-TRV-07, CL-TRV-08): the run to work
// on, if any, once an occurrence that waits for another run of the task is postponed.
import { toEpochMs } from '@/lib/time';

import { catchUpOf } from './catch-up';
import { scheduledDue } from './due';
import { holdingBack, postponeScheduled } from './postponement';
import { epochOf, isRunning, startRequested, startRun } from './runs';

import type { DueContext } from './due';
import type { RunRow, RunStart, TaskState } from './runs';
import type { ScheduledTask } from './types';
import type { Database } from '@/lib/db';
import type { ParamReader } from '@/lib/params';
import type { EpochMs } from '@/lib/time';
import type { TaskKey } from '@/lib/wake-plan';

/** A database pass: its id, its budget's end, the parameters it read, its started tasks. */
export type Pass = Readonly<{
  db: Database;
  id: string;
  endsAt: EpochMs;
  params: ParamReader;
  timeZone: string;
  /** The tasks that started a scheduled run in this pass: one each. */
  started: Set<TaskKey>;
}>;

/** A task's turn in a pass: what the pass knows of it now. */
type Turn = Readonly<{ pass: Pass; task: ScheduledTask; state: TaskState; context: DueContext }>;

/**
 * The resumption of an interrupted run from its cursor and its progress, in its own pass,
 * with its parent run and its competition day (TRV-30, CA-TRV-09, CL-TRV-07). A scheduled
 * one is the task's catch-up run while one is still to start, and is then due at the
 * occurrence the catch-up run is due for when later, standing for it (CL-TRV-08).
 */
function resumptionOf(turn: Turn, run: RunRow): RunStart {
  const { pass, task, state, context } = turn;
  const catchUp = run.trigger === 'scheduled' ? catchUpOf(task, state, context) : null;
  const dueAt = epochOf(run.dueAt);
  return {
    taskKey: run.taskKey,
    trigger: run.trigger,
    dueAt: catchUp === null ? dueAt : toEpochMs(Math.max(dueAt, catchUp)),
    passId: run.passId ?? pass.id,
    parentRunId: run.parentRunId,
    competitionDayOn: run.competitionDayOn,
    cursor: run.cursor,
    progressAt: run.progressAt === null ? null : context.at,
  };
}

/**
 * The one scheduled run of the turn's task per pass, for its due occurrence or its catch-up
 * run (CL-TRV-08), a chained one in its parent's pass (TRV-26). The latest occurrence that it
 * stands for and that waited for the task's last run is journaled as postponed: one after the
 * task's last scheduled occurrence that came before that run ended, or, for the catch-up run,
 * its missed occurrence when that run ended after the miss (TRV-28, CL-TRV-07).
 */
async function startScheduled(turn: Turn): Promise<RunRow | null> {
  const { pass, task, state, context } = turn;
  if (pass.started.has(task.key)) {
    return null;
  }
  const due = await scheduledDue(task, state, context);
  if (due === null || due.dueAt > context.at) {
    return null;
  }
  pass.started.add(task.key);
  await postponeScheduled(turn, due.dueAt);
  const start: RunStart = {
    taskKey: task.key,
    trigger: 'scheduled',
    dueAt: due.dueAt,
    passId: due.parent?.passId ?? pass.id,
    parentRunId: due.parent?.id ?? null,
  };
  return startRun(pass.db, start, context.at);
}

/**
 * The run of the turn's task to work on now, if any, and the one place where a run starts
 * (TRV-28): the one that runs; the resumption of an interrupted run (TRV-30), the catch-up run
 * included; the on-demand run that waited (CL-COL-20); or its scheduled run, its catch-up run
 * included (CL-TRV-08). An occurrence that has come is journaled as postponed whenever another
 * run of the task goes before it: one of the first three, or the run that ended after the
 * occurrence's run became due (CL-TRV-07).
 */
export async function nextRun(turn: Turn): Promise<RunRow | null> {
  const { pass, state, context } = turn;
  const { latest, requested } = state;
  if (isRunning(latest)) {
    return holdingBack(turn, latest);
  }
  if (latest?.result === 'interrupted') {
    return holdingBack(turn, await startRun(pass.db, resumptionOf(turn, latest), context.at));
  }
  if (requested !== null) {
    const moment = { passId: pass.id, at: context.at };
    return holdingBack(turn, await startRequested(pass.db, requested, moment));
  }
  return startScheduled(turn);
}
