// The judgement of the run check (TRV-31, CL-TRV-08, CL-TRV-23): the occurrences of a task
// that it judges, whether each is missed, and what the runs it read say of the last miss.
import { toEpochMs } from '@/lib/time';

import { computedDueAt } from './due';
import { localTimesOf, occurrencesBetween } from './occurrences';

import type { CatchUpFacts } from './catch-up';
import type { ScheduledTask, TaskRunResult, TaskRunTrigger } from './types';
import type { Database } from '@/lib/db';
import type { ParamReader } from '@/lib/params';
import type { EpochMs } from '@/lib/time';
import type { TaskKey } from '@/lib/wake-plan';

/** A run that started, as the check reads it: its end and result are null while it runs. */
export type Span = Readonly<{
  task: TaskKey;
  trigger: TaskRunTrigger;
  start: EpochMs;
  end: EpochMs | null;
  result: TaskRunResult | null;
}>;

/** What the check judges by: its instant, the margin, the owner's settings and the runs it read. */
export type Judgement = Readonly<{
  db: Database;
  at: EpochMs;
  params: ParamReader;
  timeZone: string;
  marginMs: number;
  spans: readonly Span[];
}>;

/** The occurrences of `task` after `floor` whose margin has passed (CL-TRV-08). */
export async function occurrencesOf(
  task: ScheduledTask,
  floor: EpochMs,
  check: Judgement,
): Promise<readonly EpochMs[]> {
  const until = toEpochMs(check.at - check.marginMs);
  const isChecked = (instant: EpochMs) => instant > floor && instant <= until;
  const found: EpochMs[] = [];
  for (const schedule of task.schedules) {
    if (schedule.kind === 'chained') {
      const ends = check.spans
        .filter((span) => schedule.after.includes(span.task) && span.result === 'succeeded')
        .flatMap((span) => span.end ?? []);
      found.push(...ends.filter((end) => isChecked(end)));
    } else if (schedule.kind === 'computed') {
      const dueAt = await computedDueAt(task.key, schedule, check);
      found.push(...(dueAt !== null && isChecked(dueAt) ? [dueAt] : []));
    } else {
      const local = localTimesOf(schedule, check.params);
      found.push(...occurrencesBetween({ after: floor, until }, local, check.timeZone));
    }
  }
  return found;
}

/** Whether `span` ended by `deadline`. */
const isEndedBy = (span: Span, deadline: number) => span.end !== null && span.end <= deadline;

/**
 * Whether `span` counts as the day's run of a task with a ready guard: a scheduled run, or a
 * manual one that succeeded, which satisfies the day's occurrence (CL-TRV-23); a manual run
 * that failed, was cut or still runs does not.
 */
const isDaysRun = (span: Span) => span.trigger === 'scheduled' || span.result === 'succeeded';

/**
 * Whether `occurrence` of `task` is missed: no run started at or after it succeeded by
 * the occurrence plus the margin (TRV-31, CL-TRV-08); for a task with a ready guard, the
 * statistics update, the day's run has not started by the occurrence plus the margin, or
 * none of those has a result by the cut-off plus the margin, so that a run waiting for the
 * source is running and a late source is never missed (CL-TRV-23).
 */
export function isMissed(task: ScheduledTask, occurrence: EpochMs, check: Judgement): boolean {
  const startDeadline = occurrence + check.marginMs;
  const started = check.spans.filter((span) => span.task === task.key && span.start >= occurrence);
  const { readyGuard } = task;
  if (readyGuard === undefined) {
    return started.every((span) => span.result !== 'succeeded' || !isEndedBy(span, startDeadline));
  }
  const inTime = started.filter((span) => span.start <= startDeadline && isDaysRun(span));
  const resultDeadline =
    readyGuard.cutoff(occurrence, check.params, check.timeZone) + check.marginMs;
  const hasResult = inTime.some((span) => isEndedBy(span, resultDeadline));
  return inTime.length === 0 || (!hasResult && check.at >= resultDeadline);
}

/** What the runs of `spans` say about the last missed occurrence `lastMiss` (CL-TRV-08). */
export function factsOf(spans: readonly Span[], lastMiss: CatchUpFacts['lastMiss']): CatchUpFacts {
  const lastStartOf = (isCounted: (span: Span) => boolean) => {
    const starts = spans.filter((span) => isCounted(span)).map((span) => span.start);
    return starts.length === 0 ? null : toEpochMs(Math.max(...starts));
  };
  const isScheduled = (span: Span) => span.trigger === 'scheduled';
  return {
    lastMiss,
    lastScheduledStartedAt: lastStartOf(isScheduled),
    lastSuccessStartedAt: lastStartOf((span) => span.result === 'succeeded'),
    lastScheduledEndStartedAt: lastStartOf(
      (span) => isScheduled(span) && span.result !== null && span.result !== 'interrupted',
    ),
  };
}
