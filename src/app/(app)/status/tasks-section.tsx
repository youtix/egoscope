import { taskOverview } from '@/lib/scheduler';
import { formatInstant } from '@/lib/time';
import { Card, DefinitionList, GlossaryTerm, StatusPill } from '@/lib/ui';
import { sentence, valueLabel } from '@/lib/wording';

import { dueInstantText, PastInstant } from './instants';
import { statusContext } from './queries';

import type { StatusContext } from './queries';
import type {
  Registry,
  ScheduledTask,
  TaskLine,
  TaskRunResult,
  TaskSchedule,
} from '@/lib/scheduler';
import type { DefinitionItem, Tone } from '@/lib/ui';
import type { TaskKey } from '@/lib/wake-plan';
import type { ReactNode } from 'react';

// "16:30 and 23:00", as people list times.
const TIMES = new Intl.ListFormat('en-GB', { type: 'conjunction' });

/** The names of tasks, separated by commas, since a name can hold an "and". */
const namesOf = (keys: readonly TaskKey[]): string =>
  keys.map((key) => valueLabel('TaskKey', key)).join(', ');

/** What the entry of one task shows: the task, its line, the tasks it follows whose pass it shares. */
type TaskEntry = Readonly<{
  task: ScheduledTask;
  line: TaskLine;
  passMates: readonly TaskKey[];
}>;

/** What the entries share: the moment and the parameters of the screen, and the tasks it lists. */
type Listing = Readonly<{ context: StatusContext; listed: ReadonlySet<TaskKey> }>;

/**
 * The tasks that `task` follows and whose last run was in the pass of its own last run: a
 * run and the work chained to it are one pass (TRV-26).
 */
function passMatesOf(
  task: ScheduledTask,
  line: TaskLine,
  lines: readonly TaskLine[],
): readonly TaskKey[] {
  const followed = new Set(
    task.schedules.flatMap((schedule) => (schedule.kind === 'chained' ? schedule.after : [])),
  );
  return lines
    .filter(
      (other) =>
        followed.has(other.task) &&
        other.lastRun !== null &&
        other.lastRun.passId === line.lastRun?.passId,
    )
    .map((other) => other.task);
}

/** The entry of each task of `registry`, in its order. */
function entriesOf(registry: Registry, lines: readonly TaskLine[]): readonly TaskEntry[] {
  return registry.flatMap((task) =>
    lines
      .filter((line) => line.task === task.key)
      .map((line) => ({ task, line, passMates: passMatesOf(task, line, lines) })),
  );
}

/**
 * A schedule in words (TRV-26, TRV-27): its clock times in the owner's zone, the tasks it
 * follows, or that work makes it due. A chain names only the tasks that the screen lists,
 * and says nothing when it lists none, since the scheduler passes over the others (CL-TRV-34).
 */
function scheduleText(schedule: TaskSchedule, { context, listed }: Listing): string | null {
  switch (schedule.kind) {
    case 'daily': {
      const times = TIMES.format(schedule.times(context.params));
      return sentence('crossCutting.statusEveryDayAt', { times });
    }
    case 'weekly': {
      const { weekday, time } = schedule.occurrence(context.params);
      return weekday === 'every_day'
        ? sentence('crossCutting.statusEveryDayAt', { times: time })
        : sentence('crossCutting.statusEveryWeekdayAt', {
            day: valueLabel('BackupDay', weekday),
            time,
          });
    }
    case 'chained': {
      const followed = schedule.after.filter((key) => listed.has(key));
      return followed.length === 0
        ? null
        : sentence('crossCutting.statusAfterTasks', { tasks: namesOf(followed) });
    }
    case 'computed': {
      return sentence('crossCutting.statusWhenWorkIsDue');
    }
  }
}

/** The schedules of a task, one line each, or no fact when none has words. */
function scheduleItems(task: ScheduledTask, listing: Listing): readonly DefinitionItem[] {
  const texts = task.schedules
    .map((schedule) => scheduleText(schedule, listing))
    .filter((text) => text !== null);
  return texts.length === 0
    ? []
    : [
        {
          term: sentence('crossCutting.statusSchedule'),
          details: texts.map((text) => <p key={text}>{text}</p>),
        },
      ];
}

/** The tone of a result, which only adds to its words (IHM-61). */
function toneOf(result: TaskRunResult): Tone {
  switch (result) {
    case 'succeeded': {
      return 'success';
    }
    case 'failed': {
      return 'danger';
    }
    case 'interrupted':
    case 'source_late': {
      return 'warning';
    }
  }
}

/** The last run: its result, or that it runs, then its trigger, its start and its end (TRV-26, TRV-33). */
function LastRun({
  run,
  zone,
}: Readonly<{ run: NonNullable<TaskLine['lastRun']>; zone: string }>): ReactNode {
  const trigger = valueLabel('TaskRunTrigger', run.trigger);
  const start = formatInstant(run.startedAt, zone, 'short');
  return (
    <div className="flex flex-col items-start gap-1">
      {run.result === null ? (
        <StatusPill label={sentence('crossCutting.statusRunning')} tone="info" />
      ) : (
        <StatusPill label={valueLabel('TaskRunResult', run.result)} tone={toneOf(run.result)} />
      )}
      <p>
        {run.finishedAt === null
          ? sentence('crossCutting.statusRunStarted', { trigger, start })
          : sentence('crossCutting.statusRunEnded', {
              trigger,
              start,
              end: formatInstant(run.finishedAt, zone, 'short'),
            })}
      </p>
    </div>
  );
}

/** The facts of a task: its schedule, its last run and its pass, its last success, the run that waits and the next one. */
function factsOf(
  { task, line, passMates }: TaskEntry,
  listing: Listing,
  isFirstPass: boolean,
): readonly DefinitionItem[] {
  const { context } = listing;
  return [
    ...scheduleItems(task, listing),
    {
      term: sentence('crossCutting.statusLastRun'),
      details:
        line.lastRun === null ? (
          sentence('crossCutting.statusNotRunYet')
        ) : (
          <LastRun run={line.lastRun} zone={context.zone} />
        ),
    },
    ...(passMates.length === 0
      ? []
      : [
          {
            term: <GlossaryTerm term="pass" plain={!isFirstPass} />,
            key: 'pass',
            details: sentence('crossCutting.statusSharedPass', { tasks: namesOf(passMates) }),
          },
        ]),
    {
      term: sentence('crossCutting.statusLastSuccess'),
      details:
        line.lastSuccessAt === null ? (
          sentence('crossCutting.statusNoSuccessYet')
        ) : (
          <PastInstant instant={line.lastSuccessAt} moment={context} />
        ),
    },
    ...(line.requestedAt === null
      ? []
      : [
          {
            term: sentence('crossCutting.statusRequestedRun'),
            details: sentence('crossCutting.statusRequestWaits', {
              date: formatInstant(line.requestedAt, context.zone, 'short'),
            }),
          },
        ]),
    {
      term: sentence('crossCutting.statusNextRun'),
      details:
        line.nextRunAt === null
          ? sentence('crossCutting.statusNoNextRun')
          : dueInstantText(line.nextRunAt, context),
    },
  ];
}

/**
 * The scheduled tasks on the status screen (TRV-26, TRV-32, TRV-46): each task of
 * `registry`, in its order, with its plain name, its schedule, its last run with its start,
 * its end, its result and its trigger, the pass it shares with a task it follows, its last
 * success with the time elapsed, which shows a complete outage at the next visit, an
 * on-demand run that waits, and its next scheduled run.
 */
export async function TasksSection({
  registry,
}: Readonly<{ registry: Registry }>): Promise<ReactNode> {
  const context = await statusContext();
  const entries = entriesOf(registry, await taskOverview(context.db, registry, context.at));
  const listing = { context, listed: new Set(registry.map(({ key }) => key)) };
  const firstPass = entries.find(({ passMates }) => passMates.length > 0);
  return (
    <Card title={sentence('crossCutting.statusTasks')}>
      <ul className="flex flex-col gap-6">
        {entries.map((entry) => (
          <li key={entry.task.key} className="flex flex-col gap-3">
            <h3 className="font-semibold">{valueLabel('TaskKey', entry.task.key)}</h3>
            <DefinitionList items={factsOf(entry, listing, entry === firstPass)} />
          </li>
        ))}
      </ul>
    </Card>
  );
}
