import { asc } from 'drizzle-orm';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase, journalEntries, schedulerLease, taskRuns } from '@/lib/db';
import { DATABASE_TEST_TIMEOUT_MS } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import type { ScheduledTask } from './types';
import type { Database } from '@/lib/db';
import type { TaskKey } from '@/lib/wake-plan';

// An on-demand run asked in a test starts no pass of its own.
vi.mock(import('next/server'), () => ({ after: vi.fn() }));

const PROCESS_FAKE = Symbol.for('egoscope.runtime-cache.process-fake');
const MINUTE = 60_000;
const PASS = '00000000-0000-4000-8000-000000000002';
/** An instant of November 2026 in UTC, by its day, its hour and its minute. */
const nov = (day: number, hour: number, minute = 0) =>
  toEpochMs(Date.UTC(2026, 10, day, hour, minute));
// Tuesday 24 November 2026, 10:00 UTC, 11:00 in Paris, the default zone.
const AT = nov(24, 10);

/** The scheduler and the wake plan as a deployment loads them, over the process's fake cache. */
async function load() {
  vi.resetModules();
  vi.stubEnv('EGOSCOPE_FAKES', 'runtime-cache');
  vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_test');
  vi.stubGlobal(PROCESS_FAKE, undefined);
  return { wakePlan: await import('@/lib/wake-plan'), ...(await import('.')) };
}

/** The hour and minute of an instant in UTC, or null. */
const hm = (date: Date | null) => date?.toISOString().slice(11, 16) ?? null;

/**
 * The news collection at `times` in Paris and detection chained to it, each chunk a minute,
 * on a database of their own on Wednesday 25 November at 03:12 UTC: the collection due at
 * 03:00 ran a minute, and detection's run for it wrote its cursor at 03:02, then its function
 * stopped (TRV-30). Gives what passes at given instants and detection's calls.
 */
async function cutDetection(times: readonly string[]) {
  const database = await createTestDatabase();
  onTestFinished(database.close);
  const { db } = database;
  const api = await load();
  const clock = fixedClock(nov(25, 3, 12));
  onTestFinished(installFakeClock(clock));
  const detectionCalls: { run: number; cursor: string | null }[] = [];
  const aMinute =
    (key: TaskKey): ScheduledTask['run'] =>
    async ({ runId, cursor }) => {
      await Promise.resolve();
      if (key === 'detection') {
        detectionCalls.push({ run: runId, cursor });
      }
      clock.advance(MINUTE);
      return { kind: 'done', result: 'succeeded' };
    };
  const registry: ScheduledTask[] = [
    {
      key: 'news-collection',
      schedules: [{ kind: 'daily', times: () => times }],
      run: aMinute('news-collection'),
    },
    {
      key: 'detection',
      schedules: [{ kind: 'chained', after: ['news-collection'] }],
      run: aMinute('detection'),
    },
  ];
  const ran = { trigger: 'scheduled', passId: PASS } as const;
  const [collection] = await db
    .insert(taskRuns)
    .values({
      ...ran,
      taskKey: 'news-collection',
      dueAt: new Date(nov(25, 3)),
      startedAt: new Date(nov(25, 3)),
      finishedAt: new Date(nov(25, 3, 1)),
      result: 'succeeded',
    })
    .returning();
  await db.insert(taskRuns).values({
    ...ran,
    taskKey: 'detection',
    dueAt: new Date(nov(25, 3, 1)),
    startedAt: new Date(nov(25, 3, 1)),
    progressAt: new Date(nov(25, 3, 2)),
    parentRunId: collection?.id,
    cursor: 'd',
  });
  /** Runs a pass at each of `instants`, in order. */
  const passAt = async (instants: readonly number[]) => {
    for (const at of instants) {
      clock.advance(at - clock.now());
      await api.execute(db, registry);
    }
  };
  return { db, api, registry, passAt, detectionCalls };
}

/**
 * The runs, each as its task, trigger, occurrence, start, end, result, parent and cursor; the
 * postponements and misses journaled; and whether the last run shares its parent's pass.
 */
async function seen(db: Database) {
  const runs = await db.select().from(taskRuns).orderBy(asc(taskRuns.id));
  const entries = await db.select().from(journalEntries).orderBy(asc(journalEntries.id));
  const last = runs.at(-1);
  const parent = runs.find((run) => run.id === last?.parentRunId);
  return {
    runs: runs.map((run) => [
      run.taskKey,
      run.trigger,
      hm(run.dueAt),
      hm(run.startedAt),
      hm(run.finishedAt),
      run.result,
      run.parentRunId,
      run.cursor,
    ]),
    entries: entries.flatMap(({ messageKey, occurredAt, taskRunId }) =>
      /^task_run_(?:postponed|missed)$/u.test(messageKey)
        ? [[messageKey, hm(occurredAt), taskRunId]]
        : [],
    ),
    sharesItsParentsPass: parent !== undefined && last?.passId === parent.passId,
  };
}

describe('when a task comes due', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[TRV-26] runs a chained task once for a success of its parent, though it started in the millisecond its parent ended', async () => {
    const database = await createTestDatabase();
    onTestFinished(database.close);
    const { db } = database;
    const { execute } = await load();
    const clock = fixedClock(AT);
    onTestFinished(installFakeClock(clock));
    const calls: string[] = [];
    let isDue = true;
    // The statistics fetch, due at 10:00 UTC until it has run, and the calendar derivation,
    // chained to it. Neither handler takes any time, as a quick one may on the real clock.
    const statisticsFetch: ScheduledTask = {
      key: 'statistics-fetch',
      schedules: [
        {
          kind: 'computed',
          nextDueAt: async () => {
            await Promise.resolve();
            return isDue ? AT : null;
          },
        },
      ],
      run: async () => {
        await Promise.resolve();
        isDue = false;
        calls.push('statistics-fetch');
        return { kind: 'done', result: 'succeeded' };
      },
    };
    const derivation: ScheduledTask = {
      key: 'calendar-derivation',
      schedules: [{ kind: 'chained', after: ['statistics-fetch'] }],
      run: async () => {
        await Promise.resolve();
        calls.push('calendar-derivation');
        return { kind: 'done', result: 'succeeded' };
      },
    };
    const registry = [statisticsFetch, derivation];
    await execute(db, registry);
    // The next pass finds no new success of the parent: it ended when the derivation started.
    clock.advance(5 * MINUTE);
    await execute(db, registry);
    const runs = await db.select().from(taskRuns).orderBy(asc(taskRuns.id));
    expect({
      calls,
      runs: runs.map(({ taskKey, startedAt, finishedAt }) => ({
        taskKey,
        startedAt: startedAt?.getTime(),
        finishedAt: finishedAt?.getTime(),
      })),
    }).toStrictEqual({
      calls: ['statistics-fetch', 'calendar-derivation'],
      runs: [
        { taskKey: 'statistics-fetch', startedAt: AT, finishedAt: AT },
        { taskKey: 'calendar-derivation', startedAt: AT, finishedAt: AT },
      ],
    });
  });

  it('[CL-TRV-08] gives no occurrence to a computed schedule that throws, logs it, runs the later tasks and writes the plan', async () => {
    const database = await createTestDatabase();
    onTestFinished(database.close);
    const { db } = database;
    const { execute, wakePlan } = await load();
    const clock = fixedClock(AT);
    onTestFinished(installFakeClock(clock));
    const lines: string[] = [];
    const errors = vi.spyOn(console, 'error').mockImplementation((line: unknown) => {
      lines.push(String(line));
    });
    onTestFinished(() => {
      errors.mockRestore();
    });
    // The link check ran yesterday, so that the run checks read its schedule as well.
    await db.insert(taskRuns).values({
      taskKey: 'link-check',
      trigger: 'scheduled',
      dueAt: new Date(nov(23, 10)),
      startedAt: new Date(nov(23, 10)),
      finishedAt: new Date(nov(23, 10, 1)),
      result: 'succeeded',
      passId: PASS,
    });
    const broken: ScheduledTask = {
      key: 'link-check',
      schedules: [
        {
          kind: 'computed',
          nextDueAt: async () => {
            await Promise.resolve();
            throw new Error('A bug in the owner of the schedule.');
          },
        },
      ],
      run: async () => {
        await Promise.resolve();
        return { kind: 'done', result: 'succeeded' };
      },
    };
    // The purge at 10:30 in Paris, 09:30 UTC, which never ran: due at once.
    const purge: ScheduledTask = {
      key: 'purge',
      schedules: [{ kind: 'daily', times: () => ['10:30'] }],
      run: async () => {
        await Promise.resolve();
        return { kind: 'done', result: 'succeeded' };
      },
    };
    await execute(db, [broken, purge]);
    const runs = await db.select().from(taskRuns).orderBy(asc(taskRuns.id));
    const line = {
      level: 'error',
      message: 'A computed schedule threw: its task has no occurrence from it for now.',
      context: { task: 'link-check', error: 'Error' },
    };
    // The run checks at the start and the end of the pass, the task's turn, and the plan.
    expect({
      log: lines.map((one): unknown => JSON.parse(one)),
      runs: runs.map(({ taskKey, startedAt, result }) => ({
        taskKey,
        startedAt: startedAt?.getTime(),
        result,
      })),
      lease: await db.select().from(schedulerLease),
    }).toStrictEqual({
      log: [line, line, line, line],
      runs: [
        { taskKey: 'link-check', startedAt: nov(23, 10), result: 'succeeded' },
        { taskKey: 'purge', startedAt: AT, result: 'succeeded' },
      ],
      lease: [{ id: 1, passId: null, expiresAt: null }],
    });
    expect(await wakePlan.readPlan(clock.now())).toMatchObject({
      ok: true,
      plan: { entries: [{ task: 'purge', dueAt: nov(25, 9, 30) }] },
    });
  });

  it('[TRV-26] [TRV-28] [TRV-30] [CL-TRV-07] [CL-TRV-08] runs a chained task for a success of its parent that ended before the resumption of its cut run started, once that resumption ends', async () => {
    // The collection is also due at 04:20 in Paris, 03:20 UTC: the pass then closes
    // detection's cut run, runs the collection, resumes detection, then runs it for the
    // collection's success, in the collection's pass.
    const { db, passAt, detectionCalls } = await cutDetection(['04:00', '04:20']);
    await passAt([nov(25, 3, 20), nov(25, 3, 30), nov(25, 5, 30)]);
    expect(await seen(db)).toStrictEqual({
      runs: [
        ['news-collection', 'scheduled', '03:00', '03:00', '03:01', 'succeeded', null, null],
        ['detection', 'scheduled', '03:01', '03:01', '03:20', 'interrupted', 1, 'd'],
        ['news-collection', 'scheduled', '03:20', '03:20', '03:21', 'succeeded', null, null],
        ['detection', 'scheduled', '03:01', '03:21', '03:22', 'succeeded', 1, 'd'],
        ['detection', 'scheduled', '03:21', '03:22', '03:23', 'succeeded', 3, null],
      ],
      entries: [['task_run_postponed', '03:21', 4]],
      sharesItsParentsPass: true,
    });
    expect(detectionCalls).toStrictEqual([
      { run: 4, cursor: 'd' },
      { run: 5, cursor: null },
    ]);
  });

  it('[TRV-26] [TRV-28] [TRV-30] [TRV-33] [CL-TRV-07] [CL-TRV-08] runs a chained task for an on-demand success of its parent that the pass ran before it resumed its cut run', async () => {
    // The owner asks for the collection at 03:12 UTC; the pass of 03:15 runs it first.
    const { db, api, registry, passAt, detectionCalls } = await cutDetection(['04:00']);
    await api.requestRun(db, registry, 'news-collection');
    await passAt([nov(25, 3, 15), nov(25, 3, 20), nov(25, 3, 25), nov(25, 5, 30)]);
    expect(await seen(db)).toStrictEqual({
      runs: [
        ['news-collection', 'scheduled', '03:00', '03:00', '03:01', 'succeeded', null, null],
        ['detection', 'scheduled', '03:01', '03:01', '03:15', 'interrupted', 1, 'd'],
        ['news-collection', 'on_demand', '03:12', '03:15', '03:16', 'succeeded', null, null],
        ['detection', 'scheduled', '03:01', '03:16', '03:17', 'succeeded', 1, 'd'],
        ['detection', 'scheduled', '03:16', '03:17', '03:18', 'succeeded', 3, null],
      ],
      entries: [['task_run_postponed', '03:16', 4]],
      sharesItsParentsPass: true,
    });
    expect(detectionCalls).toStrictEqual([
      { run: 4, cursor: 'd' },
      { run: 5, cursor: null },
    ]);
  });
});
