'use client';

import { useActionState, useMemo } from 'react';

import { OnlineOnlySubmit } from '@/lib/offline';
import { Card, Form, FormField, Notice, Select } from '@/lib/ui';
import { sentence, valueLabel } from '@/lib/wording';

import { TASK_FIELD } from './task-run-field';

import type { RunTaskState } from './task-run-actions';
import type { FieldErrors, SelectOption } from '@/lib/ui';
import type { TaskKey } from '@/lib/wake-plan';
import type { ReactNode } from 'react';

/** The action that asks for a run of the task that the form names. */
export type RunTaskAction = (previous: RunTaskState, formData: FormData) => Promise<RunTaskState>;

export type RunTaskSectionProps = Readonly<{
  /** The keys of the active tasks, in the order of the registry. */
  tasks: readonly TaskKey[];
  /** The Server Action of "Run now". */
  run: RunTaskAction;
}>;

const IDLE: RunTaskState = { status: 'idle' };
const NO_ERRORS: FieldErrors = {};
// The first option, which names no task, so that a mere press runs nothing.
const NO_CHOICE: SelectOption = {
  value: '',
  label: sentence('crossCutting.statusRunTaskNoChoice'),
};

/** The error beside the list of tasks, when the last attempt named none of them. */
function errorsOf(state: RunTaskState): FieldErrors {
  const messages = state.status === 'failed' ? state.fieldErrors[TASK_FIELD] : undefined;
  return messages === undefined ? NO_ERRORS : { [TASK_FIELD]: messages.join(' ') };
}

/**
 * "Run a task" on the app status (TRV-33, IHM-70, CA-TRV-08): the active tasks by their plain
 * names, none chosen at first, and "Run now", which needs the server and says so offline
 * (IHM-58). The answer names the task and says that its run is requested, or that it waits
 * for the one in progress; the result shows in the section of the scheduled tasks.
 */
export function RunTaskSection({ tasks, run }: RunTaskSectionProps): ReactNode {
  const [state, dispatch] = useActionState(run, IDLE);
  const errors = useMemo(() => errorsOf(state), [state]);
  const options = [
    NO_CHOICE,
    ...tasks.map((key) => ({ value: key, label: valueLabel('TaskKey', key) })),
  ];
  return (
    <Card title={sentence('crossCutting.statusRunTask')}>
      <p>{sentence('crossCutting.statusRunTaskEffect')}</p>
      <Form
        action={dispatch}
        errors={errors}
        message={errors === NO_ERRORS && state.status === 'failed' ? state.message : undefined}
        errorSummaryTitle={sentence('crossCutting.statusRunTaskNotStarted')}
      >
        <Notice tone="success" message={state.status === 'succeeded' ? state.message : undefined} />
        <FormField name={TASK_FIELD} label={sentence('crossCutting.statusRunTaskField')}>
          <Select options={options} />
        </FormField>
        <OnlineOnlySubmit label={sentence('crossCutting.statusRunTaskNow')} />
      </Form>
    </Card>
  );
}
