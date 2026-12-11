// The due work of a pass (TRV-26, TRV-30): each task's due runs, one after the other, each
// worked chunk by chunk under its run's pass id, from the cursor that the run last wrote.
import { logger } from '@/lib/log';
import { now } from '@/lib/time';

import { thrownFacts } from './faults';
import { release } from './guard';
import { finishRun, loadStates, markProgress } from './runs';
import { nextRun } from './turn';

import type { RunRow, TaskState } from './runs';
import type { Pass } from './turn';
import type { ChunkOutcome, Registry, ScheduledTask, TaskContext } from './types';
import type { TaskKey } from '@/lib/wake-plan';

type States = (task: TaskKey) => TaskState;

/** One chunk of `task`; a handler that throws, a bug or a lost connection, fails its run. */
async function chunk(task: ScheduledTask, context: TaskContext): Promise<ChunkOutcome> {
  try {
    return await task.run(context);
  } catch (error) {
    logger.error('A task handler threw: its run is recorded as failed.', {
      task: task.key,
      ...thrownFacts(error),
    });
    return { kind: 'done', result: 'failed' };
  }
}

/** How a run's turn ended: done, stopped by the budget, or waiting in its ready guard. */
type Stop = ChunkOutcome['kind'] | 'waiting';

/**
 * Works `run` chunk by chunk from its cursor, once its ready guard lets it go, each
 * portion's progress and cursor written, until it ends or the pass's budget is spent, when
 * it stays running and the next pass resumes it from its cursor (TRV-30); a guard whose check
 * throws ends it as a failed chunk does (CL-TRV-23). Every chunk works under the run's pass
 * id, its parent's for a chained run, also in a later pass that goes on with the run or
 * resumes it (TRV-26). Says how it stopped.
 */
async function work(pass: Pass, task: ScheduledTask, run: RunRow): Promise<Stop> {
  const released = await release(pass, task, run);
  if (released !== 'go') {
    return released === 'waiting' ? 'waiting' : 'done';
  }
  let { cursor } = run;
  while (now() < pass.endsAt) {
    const outcome = await chunk(task, {
      db: pass.db,
      now: now(),
      budget: { endsAt: pass.endsAt },
      passId: run.passId ?? pass.id,
      cursor,
      trigger: run.trigger,
      runId: run.id,
    });
    if (outcome.kind === 'done') {
      await finishRun(pass.db, run, { result: outcome.result, at: now() });
      return 'done';
    }
    cursor = outcome.cursor;
    await markProgress(pass.db, { id: run.id, cursor }, now());
  }
  return 'more';
}

/** Runs the due runs of `task` one after the other while the budget lasts; returns the states then. */
async function runTask(pass: Pass, task: ScheduledTask, states: States): Promise<States> {
  let stateOf = states;
  while (now() < pass.endsAt) {
    const context = {
      db: pass.db,
      at: now(),
      params: pass.params,
      timeZone: pass.timeZone,
      stateOf,
    };
    const run = await nextRun({ pass, task, state: stateOf(task.key), context });
    if (run === null) {
      return stateOf;
    }
    const stop = await work(pass, task, run);
    if (stop === 'waiting') {
      return stateOf;
    }
    stateOf = await loadStates(pass.db);
    // `work` stops with 'more' only once the pass's budget is spent, which ends this loop
    // too: no test can tell this return from going on.
    if (stop === 'more') {
      return stateOf;
    }
  }
  return stateOf;
}

/**
 * Runs the due work of `tasks`, in registry order, while the budget lasts: each due run
 * worked chunk by chunk from its cursor, each chunk under its run's pass id, the one it
 * started in or, for a chained run, its parent's, in a later pass too (TRV-26, TRV-30).
 */
export async function runTasks(pass: Pass, tasks: Registry): Promise<void> {
  let stateOf = await loadStates(pass.db);
  for (const task of tasks) {
    stateOf = await runTask(pass, task, stateOf);
  }
}
