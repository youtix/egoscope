import { render, screen, within } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase, taskRuns } from '@/lib/db';
import { record } from '@/lib/journal';
import {
  DATABASE_TEST_TIMEOUT_MS,
  noStatisticsUpdateForThreeDays,
  setOwnerParam,
  STATISTICS_UPDATED_AT,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';
import { StatusPill } from '@/lib/ui';

import { TasksSection } from './tasks-section';

import type { Database, DatabaseResult } from '@/lib/db';
import type { ScheduledTask, TaskSchedule } from '@/lib/scheduler';
import type { EpochMs } from '@/lib/time';
import type { Tone } from '@/lib/ui';
import type { TaskKey } from '@/lib/wake-plan';

const harness = vi.hoisted(() => ({ getDb: vi.fn<() => Promise<DatabaseResult>>() }));
vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDb: harness.getDb,
}));

/** An instant of November 2026 in UTC, an hour behind Paris, by its day, hour and minute. */
const nov = (day: number, hour: number, minute = 0): EpochMs =>
  toEpochMs(Date.UTC(2026, 10, day, hour, minute));
// Wednesday 25 November 2026, 11:00 in Paris.
const AT = nov(25, 10);
// Thursday 19 November 2026, 15:02 in Paris.
const THREE_DAYS_LATER = toEpochMs(STATISTICS_UPDATED_AT + 3 * 24 * 60 * 60 * 1000);
const PASS = '00000000-0000-4000-8000-000000000001';
const OTHER_PASS = '00000000-0000-4000-8000-000000000002';

/** A task of a test's registry, whose handler no screen calls. */
const task = (key: TaskKey, ...schedules: readonly TaskSchedule[]): ScheduledTask => ({
  key,
  schedules,
  run: async () => {
    await Promise.resolve();
    return { kind: 'done', result: 'succeeded' };
  },
});

const daily = (...times: readonly string[]): TaskSchedule => ({
  kind: 'daily',
  times: () => times,
});
const after = (...keys: readonly TaskKey[]): TaskSchedule => ({ kind: 'chained', after: keys });
const computed = (dueAt: EpochMs | null): TaskSchedule => ({
  kind: 'computed',
  nextDueAt: async () => {
    await Promise.resolve();
    return dueAt;
  },
});

type RunValues = typeof taskRuns.$inferInsert;

/** A scheduled run of `key` that started at `startedAt` and succeeded five minutes later, unless told otherwise. */
const run = (key: TaskKey, startedAt: EpochMs, overrides: Partial<RunValues> = {}): RunValues => ({
  taskKey: key,
  trigger: 'scheduled',
  dueAt: new Date(startedAt),
  startedAt: new Date(startedAt),
  finishedAt: new Date(startedAt + 5 * 60 * 1000),
  result: 'succeeded',
  passId: PASS,
  ...overrides,
});

/** Shows the section with the tasks of `registry`. */
async function renderTasks(...registry: readonly ScheduledTask[]): Promise<void> {
  render(await TasksSection({ registry }));
}

/** The entry of the task named `name`. */
function entry(name: string): HTMLElement {
  const found = screen
    .getAllByRole('listitem')
    .find((item) => within(item).queryByRole('heading', { level: 3, name }) !== null);
  if (found === undefined) {
    throw new Error(`The section lists no "${name}".`);
  }
  return found;
}

/** The facts of the task named `name`, in order: each term, without the definition it opens, with the text of its value. */
function factsOf(name: string): readonly (readonly [string | null, string | null])[] {
  const shown = within(entry(name));
  const values = shown.getAllByRole('definition');
  return shown
    .getAllByRole('term')
    .map((term, index) => [
      term.firstChild?.textContent ?? null,
      values[index]?.textContent ?? null,
    ]);
}

/** The text that the entry of the task named `name` shows for `term`. */
const factOf = (name: string, term: string): string | null | undefined =>
  factsOf(name).find(([shown]) => shown === term)?.[1];

/** The markup of a state pill, whose tone shows in no text. */
const pill = (label: string, tone: Tone): string =>
  renderToStaticMarkup(<StatusPill label={label} tone={tone} />);

/** One schedule, the case it is, and the words that the section writes for it. */
type ScheduleCase = readonly [string, TaskSchedule, string];
const SCHEDULES: readonly ScheduleCase[] = [
  [
    'its time, from the parameters',
    { kind: 'daily', times: (params) => [params.get('scheduler.purgeTime')] },
    'Every day at 04:00',
  ],
  ['its several times', daily('16:30', '23:00'), 'Every day at 16:30 and 23:00'],
  [
    'its weekday and its time, from the parameters',
    {
      kind: 'weekly',
      occurrence: (params) => ({ weekday: 'friday', time: params.get('backups.time') }),
    },
    'Every Friday at 05:00',
  ],
  [
    'every day, for a weekly schedule set so',
    { kind: 'weekly', occurrence: () => ({ weekday: 'every_day', time: '06:15' }) },
    'Every day at 06:15',
  ],
  ['the work it waits for', computed(null), 'When it has work to do'],
];

describe('TasksSection', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  const insertRuns = async (...runs: RunValues[]): Promise<void> => {
    await db.insert(taskRuns).values(runs);
  };

  /** Shows tasks whose last runs share a pass, but for the purge's. */
  async function renderChainedRuns(): Promise<void> {
    await insertRuns(
      run('statistics-update', nov(24, 14)),
      run('statistics-fetch', nov(24, 14, 10)),
      run('purge', nov(24, 14, 20), { passId: OTHER_PASS }),
      run('calendar-derivation', nov(24, 14, 30), { result: 'failed' }),
      run('recalculation', nov(24, 14, 40)),
      run('game-tracking', nov(24, 14, 50)),
    );
    await renderTasks(
      task('statistics-update', daily('15:00')),
      task('statistics-fetch', computed(null)),
      task('purge', daily('04:00')),
      task('calendar-derivation', after('statistics-update', 'statistics-fetch', 'purge')),
      // In the same pass, but after no task: it is chained to none.
      task('recalculation', computed(null)),
      task('game-tracking', after('calendar-derivation')),
      // Neither it nor the task it follows has run: they share no pass.
      task('link-check', computed(null)),
      task('notification-dispatch', after('link-check')),
    );
  }

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(AT)));
    const database = await createTestDatabase();
    onTestFinished(database.close);
    db = database.db;
    harness.getDb.mockResolvedValue({ ok: true, db });
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[TRV-26] [CL-TRV-34] lists the tasks of the registry it is given, in its order, by their plain names, and no other', async () => {
    await insertRuns(run('detection', nov(24, 22)), run('purge', nov(25, 3)));

    await renderTasks(
      task('purge', daily('04:00')),
      task('statistics-update', daily('15:00')),
      task('link-check', computed(null)),
    );

    expect(screen.getByRole('heading', { level: 2, name: 'Scheduled tasks' })).toBeVisible();
    expect(
      screen.getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent),
    ).toStrictEqual(['Data purge', 'Schedule and statistics update', 'Link check']);
  });

  it.each(SCHEDULES)(
    '[TRV-26] writes the schedule of a task: %s',
    async (_case, schedule, text) => {
      await renderTasks(task('backup', schedule));

      expect(factOf('Backup', 'Schedule')).toBe(text);
    },
  );

  it('[TRV-26] [CL-TRV-34] writes both schedules of a chained task with a due instant, naming only the tasks it follows that the screen lists', async () => {
    const derivation = after('news-collection', 'statistics-fetch', 'purge');
    await renderTasks(
      task('news-collection', daily('16:30')),
      task('purge', daily('04:00')),
      task('calendar-derivation', derivation, computed(null)),
      task('game-tracking', after('statistics-fetch', 'detection')),
    );

    expect(factOf('Calendar derivation', 'Schedule')).toBe(
      'After each successful run of: News collection, Data purgeWhen it has work to do',
    );
    // None of the tasks it follows has a line: the chain is left out.
    expect(factsOf('Game tracking')).toStrictEqual([
      ['Last run', 'No run on record'],
      ['Last success', 'No success on record'],
      ['Next run', 'None planned for now'],
    ]);
  });

  it.each([
    ['succeeded', 'Succeeded', 'success'],
    ['failed', 'Failed', 'danger'],
    ['interrupted', 'Interrupted', 'warning'],
    ['source_late', 'Source late', 'warning'],
  ] as const)(
    '[TRV-26] shows the last run with its result %s as "%s", its trigger, its start and its end',
    async (result, label, tone) => {
      await insertRuns(
        run('statistics-update', nov(23, 14)),
        run('statistics-update', nov(24, 14), { result }),
      );

      await renderTasks(task('statistics-update', daily('15:00')));

      const name = 'Schedule and statistics update';
      expect(factOf(name, 'Last run')).toBe(
        `${label}Scheduled, started Tue 24 Nov 2026, 15:00, ended Tue 24 Nov 2026, 15:05`,
      );
      expect(entry(name)).toContainHTML(pill(label, tone));
    },
  );

  it('[TRV-26] [TRV-33] shows a run that is running with its trigger and its start, the run asked meanwhile, and the next scheduled run, which neither moves', async () => {
    await insertRuns(
      run('purge', nov(25, 3)),
      run('purge', nov(25, 9, 58), {
        trigger: 'on_demand',
        finishedAt: null,
        result: null,
        passId: OTHER_PASS,
      }),
      { taskKey: 'purge', trigger: 'on_demand', dueAt: new Date(nov(25, 9, 59)) },
    );

    await renderTasks(task('purge', daily('04:00')));

    expect(factsOf('Data purge')).toStrictEqual([
      ['Schedule', 'Every day at 04:00'],
      ['Last run', 'RunningOn demand, started Wed 25 Nov 2026, 10:58'],
      ['Last success', 'Wed 25 Nov 2026, 04:056 h 55 ago'],
      ['Requested run', 'Waiting since Wed 25 Nov 2026, 10:59'],
      ['Next run', 'Thu 26 Nov 2026, 04:00'],
    ]);
    expect(entry('Data purge')).toContainHTML(pill('Running', 'info'));
  });

  it.each([
    ['its date, while it is to come', nov(25, 10, 1), 'Wed 25 Nov 2026, 11:01'],
    ['since when it is due, from that very instant', AT, 'Due since Wed 25 Nov 2026, 11:00'],
    ['since when it is due, once it has passed', nov(25, 8), 'Due since Wed 25 Nov 2026, 09:00'],
    ['that none is planned', null, 'None planned for now'],
  ])('[TRV-26] shows of the next run of a task %s', async (_case, dueAt, text) => {
    await renderTasks(task('recalculation', computed(dueAt)));

    expect(factOf('Recalculation', 'Next run')).toBe(text);
  });

  it('[TRV-26] [TRV-46] shows a task that never ran as due since its latest time at the instant of the screen', async () => {
    await renderTasks(task('purge', daily('10:30', '11:30')));

    expect(factOf('Data purge', 'Next run')).toBe('Due since Wed 25 Nov 2026, 10:30');
  });

  it('[TRV-26] shows a missed and a postponed run as no run at all, since each is a journal entry and not a result', async () => {
    await db.transaction(async (tx) => {
      await record(tx, {
        messageKey: 'task_run_missed',
        occurredAt: nov(25, 6),
        params: { task: 'purge', dueAt: nov(25, 3) },
      });
      await record(tx, {
        messageKey: 'task_run_postponed',
        occurredAt: nov(25, 7),
        params: { task: 'purge' },
      });
    });

    await renderTasks(task('purge', daily('04:00')));

    expect(factsOf('Data purge').slice(0, 3)).toStrictEqual([
      ['Schedule', 'Every day at 04:00'],
      ['Last run', 'No run on record'],
      ['Last success', 'No success on record'],
    ]);
  });

  it('[TRV-26] shows a chained run inside its pass, naming the tasks it follows that share it, beside its own start, end and result', async () => {
    await renderChainedRuns();
    const shared =
      'Shared with Schedule and statistics update, Pending statistics fetch resumption';

    expect(factsOf('Calendar derivation').slice(1, 3)).toStrictEqual([
      ['Last run', 'FailedScheduled, started Tue 24 Nov 2026, 15:30, ended Tue 24 Nov 2026, 15:35'],
      ['Pass', shared],
    ]);
    expect(factOf('Game tracking', 'Pass')).toBe('Shared with Calendar derivation');
    expect(screen.getAllByText(/^Shared with /u)).toHaveLength(2);
  });

  it('[IHM-15] opens the definition of a pass at its first label, and leaves the next one plain', async () => {
    await renderChainedRuns();

    const derivation = within(entry('Calendar derivation'));

    expect(derivation.getByRole('button', { name: 'Pass' })).toBeVisible();
    expect(screen.getAllByRole('button', { name: 'Pass' })).toHaveLength(1);
  });

  it('[TRV-32] [TRV-26] shows, after three days without a successful statistics update, the last success with the time elapsed beside the last run, which failed', async () => {
    onTestFinished(installFakeClock(fixedClock(THREE_DAYS_LATER)));
    await noStatisticsUpdateForThreeDays(db);

    await renderTasks(task('statistics-update', daily('15:00')));

    expect(factsOf('Schedule and statistics update')).toStrictEqual([
      ['Schedule', 'Every day at 15:00'],
      ['Last run', 'FailedScheduled, started Wed 18 Nov 2026, 15:00, ended Wed 18 Nov 2026, 15:02'],
      ['Last success', 'Mon 16 Nov 2026, 15:023 days ago'],
      ['Next run', 'Due since Thu 19 Nov 2026, 15:00'],
    ]);
    expect(screen.getByText('Mon 16 Nov 2026, 15:02')).toBeVisible();
    expect(screen.getByText('3 days ago')).toBeVisible();
  });

  it('[TRV-32] shows a complete outage whose last run succeeded by the time elapsed since', async () => {
    await insertRuns(run('purge', nov(22, 3)));

    await renderTasks(task('purge', daily('04:00')));

    expect(factOf('Data purge', 'Last success')).toBe('Sun 22 Nov 2026, 04:053 days ago');
  });

  it('[CL-TRV-02] writes its instants in the zone that the owner set', async () => {
    await setOwnerParam(db, 'display.timeZone', 'America/New_York');
    await insertRuns(run('purge', nov(24, 9)), {
      taskKey: 'purge',
      trigger: 'on_demand',
      dueAt: new Date(nov(25, 9, 59)),
    });

    await renderTasks(task('purge', daily('04:00')));

    expect(factsOf('Data purge').slice(1)).toStrictEqual([
      [
        'Last run',
        'SucceededScheduled, started Tue 24 Nov 2026, 04:00, ended Tue 24 Nov 2026, 04:05',
      ],
      ['Last success', 'Tue 24 Nov 2026, 04:0524 h 55 ago'],
      ['Requested run', 'Waiting since Wed 25 Nov 2026, 04:59'],
      ['Next run', 'Due since Wed 25 Nov 2026, 04:00'],
    ]);
  });
});
