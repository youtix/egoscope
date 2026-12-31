import { describe, expect, it, vi } from 'vitest';

import { nextDueAt as calendarDerivationDueAt } from '@/lib/calendar-events';
import { nextDueAt as statisticsFetchDueAt } from '@/lib/games';
import { nextDueAt as linkCheckDueAt } from '@/lib/imports';
import { storedValueOf } from '@/lib/params';
import { nextDueAt as recalculationDueAt } from '@/lib/sensitivity';
import { toEpochMs } from '@/lib/time';

import { runBackupTask } from './backup';
import { runCalendarDerivation } from './calendar-derivation';
import { runLinkCheck } from './link-check';
import { notYetImplemented } from './not-yet-implemented';
import { purge } from './purge';
import { runRecalculation } from './recalculation';
import { PRODUCTION_HANDLERS, registry, TASKS } from './registry';
import { runStatisticsFetch } from './statistics-fetch';
import { runStatisticsUpdate } from './statistics-update';

import type { HandlerTable, TaskHandlers } from './registry';
import type { ParamReader } from '@/lib/params';
import type {
  ChunkOutcome,
  ProbeOutcome,
  Registry,
  ScheduledTask,
  TaskProbe,
  TaskSchedule,
} from '@/lib/scheduler';

/** A call that answers `value` on a later turn, as a real one does. */
const answer =
  <T>(value: T) =>
  async (): Promise<T> => {
    await Promise.resolve();
    return value;
  };

const succeed = answer<ChunkOutcome>({ kind: 'done', result: 'succeeded' });
const nothingDue = answer(null);
const guardCalls = {
  call: answer<ProbeOutcome>({ found: true }),
  check: answer({ ready: true } as const),
};
const ran: TaskHandlers = { run: succeed };
const dueInstant: TaskHandlers = { run: succeed, nextDueAt: nothingDue };

// Complete handlers of every task, as its owner gives them.
const HANDLERS: HandlerTable = {
  'statistics-update': { run: succeed, readyGuard: guardCalls },
  'statistics-fetch': dueInstant,
  'news-collection': ran,
  detection: ran,
  'classification-resume': dueInstant,
  'calendar-derivation': dueInstant,
  recalculation: dueInstant,
  'link-check': dueInstant,
  purge: ran,
  backup: ran,
  'game-tracking': dueInstant,
  'notification-dispatch': dueInstant,
};

const LOT_1 = [
  'statistics-update',
  'statistics-fetch',
  'calendar-derivation',
  'recalculation',
  'link-check',
  'purge',
  'backup',
];
const EVERY_TASK = [
  'statistics-update',
  'statistics-fetch',
  'news-collection',
  'detection',
  'classification-resume',
  'calendar-derivation',
  'recalculation',
  'link-check',
  'purge',
  'backup',
  'game-tracking',
  'notification-dispatch',
];

// The tasks whose owner computes a due instant from its rows (module map §4).
const DUE_INSTANT = [
  'statistics-fetch',
  'classification-resume',
  'calendar-derivation',
  'recalculation',
  'link-check',
  'game-tracking',
  'notification-dispatch',
];

const keysOf = (tasks: Registry) => tasks.map(({ key }) => key);

/** The parameters in force: `overrides` over the registry's defaults. */
const paramsOf = (overrides: Readonly<Record<string, unknown>> = {}): ParamReader => ({
  get: (key) => storedValueOf(key, overrides[key]),
});

type TimedSchedule = Extract<TaskSchedule, Readonly<{ kind: 'daily' | 'weekly' }>>;
type ChainedSchedule = Extract<TaskSchedule, Readonly<{ kind: 'chained' }>>;
const isTimed = (schedule: TaskSchedule): schedule is TimedSchedule =>
  schedule.kind === 'daily' || schedule.kind === 'weekly';
const isChained = (schedule: TaskSchedule): schedule is ChainedSchedule =>
  schedule.kind === 'chained';

/** The local times of `schedule` with the parameters `params`. */
const timesOf = (schedule: TimedSchedule, params: ParamReader) =>
  schedule.kind === 'daily' ? { times: schedule.times(params) } : schedule.occurrence(params);

/** The timed schedules of `tasks` with the parameters `params`. */
const timedSchedules = (tasks: Registry, params: ParamReader) =>
  tasks.flatMap(({ key, schedules }) =>
    schedules.filter(isTimed).map((schedule) => ({ key, ...timesOf(schedule, params) })),
  );

const taskOf = (tasks: Registry, key: ScheduledTask['key']) =>
  tasks.find((task) => task.key === key);

describe('the task registry', () => {
  it('[TRV-25] [TRV-26] describes the twelve tasks by their plain English names, owning requirements and lots, in the order a pass runs them', () => {
    expect(
      Object.entries(TASKS).map(([key, { name, requirements, lot }]) => ({
        key,
        name,
        requirements,
        lot,
      })),
    ).toStrictEqual([
      {
        key: 'statistics-update',
        name: 'Schedule and statistics update',
        requirements: ['TRV-25', 'STA-32'],
        lot: 1,
      },
      {
        key: 'statistics-fetch',
        name: 'Pending statistics fetch resumption',
        requirements: ['TRV-25', 'STA-36', 'STA-39'],
        lot: 1,
      },
      {
        key: 'news-collection',
        name: 'News collection',
        requirements: ['TRV-25', 'COL-12'],
        lot: 2,
      },
      { key: 'detection', name: 'Event detection', requirements: ['TRV-25', 'COL-16'], lot: 2 },
      {
        key: 'classification-resume',
        name: 'Classification queue resumption',
        requirements: ['TRV-25', 'DET-10'],
        lot: 2,
      },
      { key: 'calendar-derivation', name: 'Calendar derivation', requirements: ['SEN-02'], lot: 1 },
      {
        key: 'recalculation',
        name: 'Recalculation',
        requirements: ['SEN-34', 'SEN-36', 'SEN-37'],
        lot: 1,
      },
      { key: 'link-check', name: 'Link check', requirements: ['IMP-17'], lot: 1 },
      { key: 'purge', name: 'Data purge', requirements: ['TRV-25', 'TRV-48', 'COL-39'], lot: 1 },
      { key: 'backup', name: 'Backup', requirements: ['TRV-25', 'TRV-50'], lot: 1 },
      { key: 'game-tracking', name: 'Game tracking', requirements: ['TRV-25', 'SUI-12'], lot: 2 },
      {
        key: 'notification-dispatch',
        name: 'Notification sending',
        requirements: ['TRV-25', 'TEL-10', 'TEL-20', 'TEL-35'],
        lot: 2,
      },
    ]);
  });

  it('[TRV-25] binds each timed task to its parameters: the statistics update at 15:00, the collection at 16:30 and 23:00, the purge at 04:00 and the backup on Monday at 05:00 by default', () => {
    const tasks = registry(2, HANDLERS);

    expect(timedSchedules(tasks, paramsOf())).toStrictEqual([
      { key: 'statistics-update', times: ['15:00'] },
      { key: 'news-collection', times: ['16:30', '23:00'] },
      { key: 'purge', times: ['04:00'] },
      { key: 'backup', weekday: 'monday', time: '05:00' },
    ]);
    expect(
      timedSchedules(
        tasks,
        paramsOf({
          'scheduler.statsUpdateTime': '14:45',
          'collection.times': ['17:00', '22:15'],
          'scheduler.purgeTime': '03:30',
          'backups.weekday': 'every_day',
          'backups.time': '06:10',
        }),
      ),
    ).toStrictEqual([
      { key: 'statistics-update', times: ['14:45'] },
      { key: 'news-collection', times: ['17:00', '22:15'] },
      { key: 'purge', times: ['03:30'] },
      { key: 'backup', weekday: 'every_day', time: '06:10' },
    ]);
  });

  it("[TRV-25] [CL-TRV-23] lets the statistics update wait for the source's refresh, through its owner's calls, until scheduler.statsUpdateCutoff of its owner's day", () => {
    const guard = taskOf(registry(1, HANDLERS), 'statistics-update')?.readyGuard;
    // 15:00 in Paris on Monday 30 November 2026, 14:00 UTC; 09:00 on 1 December in
    // Auckland, still 30 November in UTC.
    const parisDue = toEpochMs(Date.UTC(2026, 10, 30, 14));
    const aucklandDue = toEpochMs(Date.UTC(2026, 10, 30, 20));

    expect({ probe: guard?.probe, call: guard?.call, check: guard?.check }).toStrictEqual({
      probe: 'stats-source-refresh',
      ...guardCalls,
    });
    expect([
      guard?.cutoff(parisDue, paramsOf(), 'Europe/Paris'),
      guard?.cutoff(
        aucklandDue,
        paramsOf({ 'scheduler.statsUpdateCutoff': '14:00' }),
        'Pacific/Auckland',
      ),
    ]).toStrictEqual([Date.UTC(2026, 10, 30, 19), Date.UTC(2026, 11, 1, 1)]);
  });

  it('[TRV-25] [TRV-26] chains detection after the collection, the calendar derivation after the statistics tasks and detection, the game tracking after them and the recalculation, and the notification sending after every other task, each after the tasks it follows', () => {
    const tasks = registry(2, HANDLERS);
    const chains = tasks.flatMap(({ key, schedules }) =>
      schedules.filter(isChained).map(({ after }) => ({ key, after })),
    );

    expect(chains).toStrictEqual([
      { key: 'detection', after: ['news-collection'] },
      {
        key: 'calendar-derivation',
        after: ['statistics-update', 'statistics-fetch', 'detection'],
      },
      {
        key: 'game-tracking',
        after: ['statistics-update', 'statistics-fetch', 'calendar-derivation', 'recalculation'],
      },
      {
        key: 'notification-dispatch',
        after: EVERY_TASK.filter((key) => key !== 'notification-dispatch'),
      },
    ]);
    expect(keysOf(tasks)).toStrictEqual(EVERY_TASK);
    const order = keysOf(tasks);
    expect(
      chains.filter(({ key, after }) =>
        after.some((parent) => order.indexOf(parent) > order.indexOf(key)),
      ),
    ).toStrictEqual([]);
  });

  it('[TRV-25] [TRV-26] schedules each task by its kinds, the seven tasks of a due instant by the one that their owner computes', () => {
    const tasks = registry(2, HANDLERS);

    expect(
      tasks.map(({ key, schedules }) => ({ key, kinds: schedules.map(({ kind }) => kind) })),
    ).toStrictEqual([
      { key: 'statistics-update', kinds: ['daily'] },
      { key: 'statistics-fetch', kinds: ['computed'] },
      { key: 'news-collection', kinds: ['daily'] },
      { key: 'detection', kinds: ['chained'] },
      { key: 'classification-resume', kinds: ['computed'] },
      { key: 'calendar-derivation', kinds: ['chained', 'computed'] },
      { key: 'recalculation', kinds: ['computed'] },
      { key: 'link-check', kinds: ['computed'] },
      { key: 'purge', kinds: ['daily'] },
      { key: 'backup', kinds: ['weekly'] },
      { key: 'game-tracking', kinds: ['chained', 'computed'] },
      { key: 'notification-dispatch', kinds: ['chained', 'computed'] },
    ]);
    expect(
      tasks
        .filter(({ schedules }) =>
          schedules.some(
            (schedule) => schedule.kind === 'computed' && schedule.nextDueAt === nothingDue,
          ),
        )
        .map(({ key }) => key),
    ).toStrictEqual(DUE_INSTANT);
  });

  it('[TRV-25] [TRV-26] leaves out each task of a due instant while its owner gives no way to compute that instant', () => {
    expect(
      DUE_INSTANT.map((missing) => ({
        missing,
        keys: keysOf(registry(2, { ...HANDLERS, [missing]: ran })),
      })),
    ).toStrictEqual(
      DUE_INSTANT.map((missing) => ({
        missing,
        keys: EVERY_TASK.filter((key) => key !== missing),
      })),
    );
  });

  it("[TRV-25] gives the tasks of a due instant their owner's, and adds nothing that the description does not ask for", () => {
    const anotherDueInstant = answer(null);
    const tasks = registry(1, {
      ...HANDLERS,
      'link-check': { run: succeed, nextDueAt: anotherDueInstant },
      purge: { run: succeed, nextDueAt: nothingDue, readyGuard: guardCalls },
    });

    expect(taskOf(tasks, 'link-check')?.schedules).toStrictEqual([
      { kind: 'computed', nextDueAt: anotherDueInstant },
    ]);
    expect(taskOf(tasks, 'purge')?.readyGuard).toBeUndefined();
    expect(taskOf(tasks, 'purge')?.schedules.map(({ kind }) => kind)).toStrictEqual(['daily']);
  });

  it("[TRV-25] gives a task without a ready guard its owner's own probe, and none to the statistics update, which has one, nor to any other task", () => {
    const probe: TaskProbe = {
      kind: 'telegram-polling',
      state: answer(null),
      call: answer<ProbeOutcome>({ found: true }),
    };
    const tasks = registry(2, {
      ...HANDLERS,
      'statistics-update': { run: succeed, readyGuard: guardCalls, probe },
      'notification-dispatch': { ...dueInstant, probe },
    });

    expect(keysOf(tasks)).toStrictEqual(EVERY_TASK);
    expect(keysOf(tasks.filter((task) => 'probe' in task))).toStrictEqual([
      'notification-dispatch',
    ]);
    expect(taskOf(tasks, 'notification-dispatch')?.probe).toBe(probe);
  });

  it('[TRV-25] leaves the Lot 2 tasks out while EGOSCOPE_LOT is 1, the lot that the build serves by default', async () => {
    expect(keysOf(registry(1, HANDLERS))).toStrictEqual(LOT_1);

    vi.stubEnv('EGOSCOPE_LOT', '1');
    vi.resetModules();
    const lot1 = await import('./registry');
    vi.stubEnv('EGOSCOPE_LOT', '2');
    vi.resetModules();
    const lot2 = await import('./registry');

    expect(keysOf(lot1.registry(undefined, HANDLERS))).toStrictEqual(LOT_1);
    expect(keysOf(lot2.registry(undefined, HANDLERS))).toStrictEqual(EVERY_TASK);
  });

  it('[TRV-26] [TRV-31] leaves out a task that its owner has not built, or whose due instant or ready guard is missing', () => {
    const tasks = registry(2, {
      ...HANDLERS,
      'statistics-update': ran,
      'statistics-fetch': ran,
      backup: { run: notYetImplemented },
    });

    expect(keysOf(tasks)).toStrictEqual(
      EVERY_TASK.filter(
        (key) => !['statistics-update', 'statistics-fetch', 'backup'].includes(key),
      ),
    );
  });

  it("[TRV-26] runs the tasks whose owner gave their handlers, each with its owner's due instant, every other handler being still the shared placeholder", () => {
    // The built tasks, in the order of `TASKS`, each with the due instants of its computed schedules.
    const built = [
      { key: 'statistics-update', run: runStatisticsUpdate, dueInstants: [] },
      { key: 'statistics-fetch', run: runStatisticsFetch, dueInstants: [statisticsFetchDueAt] },
      {
        key: 'calendar-derivation',
        run: runCalendarDerivation,
        dueInstants: [calendarDerivationDueAt],
      },
      { key: 'recalculation', run: runRecalculation, dueInstants: [recalculationDueAt] },
      { key: 'link-check', run: runLinkCheck, dueInstants: [linkCheckDueAt] },
      { key: 'purge', run: purge, dueInstants: [] },
      { key: 'backup', run: runBackupTask, dueInstants: [] },
    ];
    expect(
      Object.entries(PRODUCTION_HANDLERS)
        .filter(([, handlers]) => handlers.run === notYetImplemented)
        .map(([key]) => key),
    ).toStrictEqual(EVERY_TASK.filter((key) => built.every((task) => task.key !== key)));
    expect(
      registry(2).map(({ key, run, schedules }) => ({
        key,
        run,
        dueInstants: schedules.flatMap((schedule) =>
          schedule.kind === 'computed' ? [schedule.nextDueAt] : [],
        ),
      })),
    ).toStrictEqual(built);
  });
});
