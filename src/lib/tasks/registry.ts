// The task registry (module map §4; TRV-25, TRV-26): what the registry says of each task,
// built or not, and the handlers that its owner gives. A task enters the registry that a
// pass runs once its lot is active and its owner's handlers are complete.
import { nextDueAt as calendarDerivationDueAt } from '@/lib/calendar-events';
import { activeLot } from '@/lib/env';
import { nextDueAt as statisticsFetchDueAt } from '@/lib/games';
import { nextDueAt as linkCheckDueAt } from '@/lib/imports';
import { nextDueAt as recalculationDueAt } from '@/lib/sensitivity';
import { localOccurrenceInstant, userDay } from '@/lib/time';

import { runBackupTask } from './backup';
import { runCalendarDerivation } from './calendar-derivation';
import { runLinkCheck } from './link-check';
import { notYetImplemented } from './not-yet-implemented';
import { purge } from './purge';
import { runRecalculation } from './recalculation';
import { runStatisticsFetch } from './statistics-fetch';
import { runStatisticsUpdate } from './statistics-update';
import { statisticsUpdateGuard } from './statistics-update-guard';

import type { Lot } from '@/lib/env';
import type { ParamReader } from '@/lib/params';
import type { ReadyGuard, Registry, ScheduledTask, TaskProbe, TaskSchedule } from '@/lib/scheduler';
import type { EpochMs } from '@/lib/time';
import type { TaskKey } from '@/lib/wake-plan';

/** A computed schedule: the due instant that its owner's code reads from its rows. */
type ComputedSchedule = Extract<TaskSchedule, Readonly<{ kind: 'computed' }>>;

/**
 * What the registry says of a task (module map §4; TRV-26): its plain English name, the
 * requirements that own it, its lot, its timed and chained schedules, bound to the
 * parameters they read, whether its owner computes a due instant from its rows, and its
 * ready guard's probe and cut-off.
 */
type TaskDescription = Readonly<{
  name: string;
  requirements: readonly string[];
  lot: Lot;
  schedules: readonly Exclude<TaskSchedule, ComputedSchedule>[];
  hasDueInstant: boolean;
  readyGuard?: Pick<ReadyGuard, 'probe' | 'cutoff'>;
}>;

/**
 * What a task's owner gives the registry (module map §4): the handler of its runs and, for
 * a task with a due instant or a ready guard, the code that computes the instant and the
 * calls of the guard; a task without a ready guard may give a probe of its own.
 */
export type TaskHandlers = Readonly<{
  run: ScheduledTask['run'];
  nextDueAt?: ComputedSchedule['nextDueAt'];
  readyGuard?: Pick<ReadyGuard, 'call' | 'check'>;
  probe?: TaskProbe;
}>;

/** The handlers of every task, by its key. */
export type HandlerTable = Readonly<Record<TaskKey, TaskHandlers>>;

/** The one local time of the day that `key` sets. */
const dailyAt =
  (key: 'scheduler.statsUpdateTime' | 'scheduler.purgeTime') =>
  (params: ParamReader): readonly string[] => [params.get(key)];

/** The statistics update's cut-off: `scheduler.statsUpdateCutoff` of its due day (CL-TRV-23). */
const statsUpdateCutoff = (dueAt: EpochMs, params: ParamReader, timeZone: string): EpochMs =>
  localOccurrenceInstant(
    userDay(dueAt, timeZone),
    params.get('scheduler.statsUpdateCutoff'),
    timeZone,
  );

const STATISTICS = ['statistics-update', 'statistics-fetch'] as const;

/**
 * What the registry says of every task, in the order a pass runs them, each chained task
 * after the tasks it follows (module map §4).
 */
export const TASKS: Readonly<Record<TaskKey, TaskDescription>> = {
  'statistics-update': {
    name: 'Schedule and statistics update',
    requirements: ['TRV-25', 'STA-32'],
    lot: 1,
    schedules: [{ kind: 'daily', times: dailyAt('scheduler.statsUpdateTime') }],
    hasDueInstant: false,
    readyGuard: { probe: 'stats-source-refresh', cutoff: statsUpdateCutoff },
  },
  'statistics-fetch': {
    name: 'Pending statistics fetch resumption',
    requirements: ['TRV-25', 'STA-36', 'STA-39'],
    lot: 1,
    schedules: [],
    hasDueInstant: true,
  },
  'news-collection': {
    name: 'News collection',
    requirements: ['TRV-25', 'COL-12'],
    lot: 2,
    schedules: [{ kind: 'daily', times: (params) => params.get('collection.times') }],
    hasDueInstant: false,
  },
  detection: {
    name: 'Event detection',
    requirements: ['TRV-25', 'COL-16'],
    lot: 2,
    schedules: [{ kind: 'chained', after: ['news-collection'] }],
    hasDueInstant: false,
  },
  'classification-resume': {
    name: 'Classification queue resumption',
    requirements: ['TRV-25', 'DET-10'],
    lot: 2,
    schedules: [],
    hasDueInstant: true,
  },
  'calendar-derivation': {
    name: 'Calendar derivation',
    requirements: ['SEN-02'],
    lot: 1,
    schedules: [{ kind: 'chained', after: [...STATISTICS, 'detection'] }],
    hasDueInstant: true,
  },
  recalculation: {
    name: 'Recalculation',
    requirements: ['SEN-34', 'SEN-36', 'SEN-37'],
    lot: 1,
    schedules: [],
    hasDueInstant: true,
  },
  'link-check': {
    name: 'Link check',
    requirements: ['IMP-17'],
    lot: 1,
    schedules: [],
    hasDueInstant: true,
  },
  purge: {
    name: 'Data purge',
    requirements: ['TRV-25', 'TRV-48', 'COL-39'],
    lot: 1,
    schedules: [{ kind: 'daily', times: dailyAt('scheduler.purgeTime') }],
    hasDueInstant: false,
  },
  backup: {
    name: 'Backup',
    requirements: ['TRV-25', 'TRV-50'],
    lot: 1,
    schedules: [
      {
        kind: 'weekly',
        occurrence: (params) => ({
          weekday: params.get('backups.weekday'),
          time: params.get('backups.time'),
        }),
      },
    ],
    hasDueInstant: false,
  },
  'game-tracking': {
    name: 'Game tracking',
    requirements: ['TRV-25', 'SUI-12'],
    lot: 2,
    schedules: [
      { kind: 'chained', after: [...STATISTICS, 'calendar-derivation', 'recalculation'] },
    ],
    hasDueInstant: true,
  },
  'notification-dispatch': {
    name: 'Notification sending',
    requirements: ['TRV-25', 'TEL-10', 'TEL-20', 'TEL-35'],
    lot: 2,
    // At the end of each pass: after a run of any other task.
    schedules: [
      {
        kind: 'chained',
        after: [
          ...STATISTICS,
          'news-collection',
          'detection',
          'classification-resume',
          'calendar-derivation',
          'recalculation',
          'link-check',
          'purge',
          'backup',
          'game-tracking',
        ],
      },
    ],
    hasDueInstant: true,
  },
};

// The handler of a task that its owner has not built yet.
const NOT_BUILT: TaskHandlers = { run: notYetImplemented };

/** The handlers of the application, each task's owner replacing its placeholder (module map §4). */
export const PRODUCTION_HANDLERS: HandlerTable = {
  'statistics-update': { run: runStatisticsUpdate, readyGuard: statisticsUpdateGuard },
  'statistics-fetch': { run: runStatisticsFetch, nextDueAt: statisticsFetchDueAt },
  'news-collection': NOT_BUILT,
  detection: NOT_BUILT,
  'classification-resume': NOT_BUILT,
  'calendar-derivation': { run: runCalendarDerivation, nextDueAt: calendarDerivationDueAt },
  recalculation: { run: runRecalculation, nextDueAt: recalculationDueAt },
  'link-check': { run: runLinkCheck, nextDueAt: linkCheckDueAt },
  purge: { run: purge },
  backup: { run: runBackupTask },
  'game-tracking': NOT_BUILT,
  'notification-dispatch': NOT_BUILT,
};

const isTaskKey = (key: string): key is TaskKey => Object.hasOwn(TASKS, key);

/** The schedules of `description`, with its owner's due instant when it has one, or none while it is missing. */
function schedulesOf(
  description: TaskDescription,
  nextDueAt: TaskHandlers['nextDueAt'],
): readonly TaskSchedule[] | null {
  if (!description.hasDueInstant) {
    return description.schedules;
  }
  return nextDueAt === undefined
    ? null
    : [...description.schedules, { kind: 'computed', nextDueAt }];
}

/**
 * The task of `description` with its owner's `handlers`, or none while they are
 * incomplete: the shared placeholder, or a due instant or the calls of a ready guard that
 * the description asks for missing. The owner's own probe goes only to a task without a
 * ready guard.
 */
function taskOf(
  key: TaskKey,
  description: TaskDescription,
  handlers: TaskHandlers,
): ScheduledTask | null {
  const schedules = schedulesOf(description, handlers.nextDueAt);
  if (schedules === null || handlers.run === notYetImplemented) {
    return null;
  }
  const task: ScheduledTask = { key, schedules, run: handlers.run };
  const guard = description.readyGuard;
  if (guard === undefined) {
    return handlers.probe === undefined ? task : { ...task, probe: handlers.probe };
  }
  return handlers.readyGuard === undefined
    ? null
    : { ...task, readyGuard: { ...guard, ...handlers.readyGuard } };
}

/**
 * The tasks that a pass runs, in their order (module map §4; TRV-25, TRV-26, TRV-31): each
 * task of the active lot, a Lot 2 task being left out while `EGOSCOPE_LOT` is 1, whose
 * owner gave complete handlers in `handlers`, the application's by default; a task that is
 * not built has no run, no journal entry and no "task not run", and a chain passes over it.
 */
export function registry(
  lot: Lot = activeLot(),
  handlers: HandlerTable = PRODUCTION_HANDLERS,
): Registry {
  return Object.keys(TASKS)
    .filter(isTaskKey)
    .flatMap((key) => {
      const description = TASKS[key];
      const task = description.lot <= lot ? taskOf(key, description, handlers[key]) : null;
      return task === null ? [] : [task];
    });
}
