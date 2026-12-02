import { asc } from 'drizzle-orm';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase, schedulerLease, taskRuns } from '@/lib/db';
import { DATABASE_TEST_TIMEOUT_MS } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import type { ScheduledTask } from './types';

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
});
