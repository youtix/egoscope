'use server';

import { refresh } from 'next/cache';
import { redirect } from 'next/navigation';

import { requireSession } from '@/lib/auth';
import { getDb } from '@/lib/db';
import { paths } from '@/lib/navigation';
import { err, ok } from '@/lib/result';
import { requestRun } from '@/lib/scheduler';
import { registry } from '@/lib/tasks';
import { sentence, valueLabel } from '@/lib/wording';

import { TASK_FIELD } from './task-run-field';

import type { ActionState, Result } from '@/lib/result';
import type { TaskKey } from '@/lib/wake-plan';
import type { Route } from 'next';

/** What the form "Run a task" shows after an attempt (TRV-33). */
export type RunTaskState = ActionState;

/** The run that was asked: its task, and whether it waits for the one in progress (CA-TRV-08). */
type AskedRun = Readonly<{ task: TaskKey; deferred: boolean }>;

/** Why no run was asked: the form names no active task, or the server cannot answer. */
type Refusal = 'no_such_task' | 'unavailable';

/** The answer to a refusal: beside the field, or on the whole form; never its cause (TRV-64). */
function refused(refusal: Refusal): RunTaskState {
  if (refusal === 'no_such_task') {
    const message = sentence('crossCutting.statusRunTaskChoose');
    return { status: 'failed', message, fieldErrors: { [TASK_FIELD]: [message] } };
  }
  const message = sentence('crossCutting.statusRunTaskUnavailable');
  return { status: 'failed', message, fieldErrors: {} };
}

/** Asks for a run of the task that the form names, once it is found among the active ones (TRV-33). */
async function askedRun(formData: FormData): Promise<Result<AskedRun, Refusal>> {
  const tasks = registry();
  const chosen = formData.get(TASK_FIELD);
  const task = tasks.find(({ key }) => key === chosen)?.key;
  if (task === undefined) {
    return err('no_such_task');
  }
  const database = await getDb();
  if (!database.ok) {
    return err('unavailable');
  }
  const request = await requestRun(database.db, tasks, task);
  return request.ok ? ok({ task, deferred: request.deferred }) : err('no_such_task');
}

/**
 * Runs a scheduled task by hand, from the app status (TRV-33, TRV-28, IHM-70): for an open
 * session only (TRV-58), and only a task of the registry of the app. The run is recorded as
 * on demand and starts once the response is sent, or when the run of the same task that is in
 * progress ends, which the answer says (CA-TRV-08): asking for the run is the whole work of
 * this action, so it reads the answer of `requestRun`, which the others ignore (CL-TRV-35).
 * A refusal asks for no run, and says nothing of its cause (TRV-64).
 */
export async function runTaskNow(
  _previous: RunTaskState,
  formData: FormData,
): Promise<RunTaskState> {
  const session = await requireSession(paths.status());
  if (!session.ok) {
    return 'redirect' in session.error
      ? // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- auth writes the target, a login or choose-password address, as a string, as screen-guard.ts reads it, so typed routes cannot check it
        redirect(session.error.redirect as Route)
      : refused('unavailable');
  }
  const asked = await askedRun(formData);
  if (!asked.ok) {
    return refused(asked.error);
  }
  refresh();
  const task = valueLabel('TaskKey', asked.value.task);
  return {
    status: 'succeeded',
    message: asked.value.deferred
      ? sentence('crossCutting.statusRunTaskWaits', { task })
      : sentence('crossCutting.statusRunTaskRequested', { task }),
  };
}
