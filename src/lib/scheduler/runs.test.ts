import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase, taskRuns } from '@/lib/db';
import { DATABASE_TEST_TIMEOUT_MS } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs, toIsoDate } from '@/lib/time';

import {
  isRunning,
  isWaiting,
  loadStates,
  recordUpdateDay,
  startRequested,
  startRun,
  waitingRunOf,
} from './runs';

import type { RunRow, RunStart, UpdateDayFacts } from './runs';
import type { ScheduledTask, TaskContext } from './types';
import type { Database } from '@/lib/db';

const PROCESS_FAKE = Symbol.for('egoscope.runtime-cache.process-fake');
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** An instant of November 2026 in UTC, by its day, its hour and its minute. */
const nov = (day: number, hour: number, minute = 0) =>
  toEpochMs(Date.UTC(2026, 10, day, hour, minute));
const PASS = '00000000-0000-4000-8000-000000000002';

/** The scheduler as a deployment loads it, over the process's fake cache. */
async function load() {
  vi.resetModules();
  vi.stubEnv('EGOSCOPE_FAKES', 'runtime-cache');
  vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_test');
  vi.stubGlobal(PROCESS_FAKE, undefined);
  return import('.');
}

/** Every run of `db`, oldest first. */
const allRuns = async (db: Database) => db.select().from(taskRuns).orderBy(asc(taskRuns.id));

/** A call that answers `value` on a later turn, as a real one does. */
const answer =
  <T>(value: T) =>
  async (): Promise<T> => {
    await Promise.resolve();
    return value;
  };

const succeeds: ScheduledTask['run'] = answer({ kind: 'done', result: 'succeeded' });

// The purge at 04:00 in Paris, 03:00 UTC in winter.
const purge: ScheduledTask = {
  key: 'purge',
  schedules: [{ kind: 'daily', times: () => ['04:00'] }],
  run: succeeds,
};

// The statistics update at 15:00 in Paris, 14:00 UTC in winter, which waits for the source
// until its cut-off five hours later.
const statisticsUpdate: ScheduledTask = {
  key: 'statistics-update',
  schedules: [{ kind: 'daily', times: () => ['15:00'] }],
  run: succeeds,
  readyGuard: {
    probe: 'stats-source-refresh',
    call: answer({ found: true }),
    check: answer({ ready: true }),
    cutoff: (dueAt) => toEpochMs(dueAt + 5 * HOUR),
  },
};

/** A scheduled run of the statistics update of the 25th that started on time and still runs. */
const row = (fields: Partial<RunRow>): RunRow => ({
  id: 1,
  taskKey: 'statistics-update',
  trigger: 'scheduled',
  dueAt: new Date(nov(25, 14)),
  startedAt: new Date(nov(25, 14)),
  progressAt: null,
  finishedAt: null,
  result: null,
  parentRunId: null,
  passId: PASS,
  competitionDayOn: null,
  probeCount: null,
  lastRefreshSeenAt: null,
  cursor: null,
  summary: {},
  ...fields,
});

describe('a run as the scheduler reads it', () => {
  it('[TRV-28] [CL-TRV-07] takes only a run that started and has no result for running', () => {
    const finished = { finishedAt: new Date(nov(25, 15)), result: 'succeeded' } as const;
    expect([
      isRunning(row({})),
      isRunning(row({ trigger: 'on_demand', startedAt: null })),
      isRunning(row(finished)),
      isRunning(null),
    ]).toStrictEqual([true, false, false, false]);
  });

  it('[CL-TRV-23] takes only a scheduled run of a task with a ready guard whose work has not begun and that has no result for waiting in its guard, and gives the guard its start', () => {
    const progressed = row({ progressAt: new Date(nov(25, 14, 5)) });
    const failed = row({ finishedAt: new Date(nov(25, 19)), result: 'failed' });
    expect([
      isWaiting(statisticsUpdate, row({})),
      isWaiting(purge, row({ taskKey: 'purge' })),
      isWaiting(statisticsUpdate, row({ trigger: 'on_demand' })),
      isWaiting(statisticsUpdate, progressed),
      isWaiting(statisticsUpdate, failed),
    ]).toStrictEqual([true, false, false, false, false]);
    // The catch-up run of the 25th, due at 14:00 UTC, started at 17:00.
    const catchUp = row({ id: 7, startedAt: new Date(nov(25, 17)) });
    expect(waitingRunOf(catchUp)).toStrictEqual({
      id: 7,
      dueAt: nov(25, 14),
      startedAt: nov(25, 17),
    });
  });
});

describe('the runs of a task', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    return database.close;
  }, DATABASE_TEST_TIMEOUT_MS);

  const insert = async (fields: Partial<typeof taskRuns.$inferInsert>) => {
    const [inserted] = await db
      .insert(taskRuns)
      .values({ taskKey: 'purge', trigger: 'scheduled', dueAt: new Date(nov(25, 3)), ...fields })
      .returning();
    if (inserted === undefined) {
      throw new Error('The run was not written.');
    }
    return inserted;
  };

  it('[TRV-28] [CL-TRV-07] takes for the latest run, of two that started in the same millisecond, the one written last', async () => {
    const startedAt = new Date(nov(25, 3));
    await insert({ startedAt, passId: PASS, finishedAt: startedAt, result: 'succeeded' });
    const second = await insert({ trigger: 'on_demand', startedAt, passId: PASS });
    const stateOf = await loadStates(db);
    expect(stateOf('purge').latest?.id).toBe(second.id);
  });

  it('[TRV-28] starts no run of a task while another of its runs runs', async () => {
    await insert({ startedAt: new Date(nov(25, 3)), passId: PASS });
    const start: RunStart = {
      taskKey: 'purge',
      trigger: 'on_demand',
      dueAt: nov(25, 4),
      passId: PASS,
    };
    expect(await startRun(db, start, nov(25, 4))).toBeNull();
    expect(await db.$count(taskRuns)).toBe(1);
  });

  it('[TRV-28] [TRV-33] starts a requested run only while it still waits and no run of its own task runs, whatever another task runs', async () => {
    const asked = { trigger: 'on_demand', dueAt: new Date(nov(25, 9)) } as const;
    await insert({ startedAt: new Date(nov(25, 3)), passId: PASS });
    const purgeAsked = await insert(asked);
    const backupAsked = await insert({ ...asked, taskKey: 'backup' });
    const moment = { passId: PASS, at: nov(25, 10) };
    const started = [
      await startRequested(db, purgeAsked, moment),
      await startRequested(db, backupAsked, moment),
    ];
    // Another pass ran the backup's request to its end meanwhile.
    const ended = { finishedAt: new Date(nov(25, 10, 1)), result: 'succeeded' } as const;
    await db.update(taskRuns).set(ended).where(eq(taskRuns.id, backupAsked.id));
    started.push(await startRequested(db, backupAsked, { passId: PASS, at: nov(25, 10, 2) }));
    expect(started.map((run) => run?.startedAt ?? null)).toStrictEqual([
      null,
      new Date(nov(25, 10)),
      null,
    ]);
  });

  it('[TRV-30] [CL-TRV-07] resumes a run cut before its first progress mark without one', async () => {
    const { execute } = await load();
    // The purge succeeded at 03:00 UTC; the owner's purge of 10:00 stopped before its first
    // chunk ended.
    const success = { finishedAt: new Date(nov(25, 3, 1)), result: 'succeeded' } as const;
    await insert({ startedAt: new Date(nov(25, 3)), passId: PASS, ...success });
    const startedAt = new Date(nov(25, 10));
    await insert({ trigger: 'on_demand', dueAt: startedAt, startedAt, passId: PASS });
    const passAt = nov(25, 10, 15);
    onTestFinished(installFakeClock(fixedClock(passAt)));
    await execute(db, [purge]);
    const runs = await db.select().from(taskRuns).orderBy(asc(taskRuns.id));
    expect(runs.slice(1).map((run) => [run.startedAt, run.progressAt, run.result])).toStrictEqual([
      [startedAt, null, 'interrupted'],
      [new Date(passAt), null, 'succeeded'],
    ]);
  });

  it('[TRV-30] [CL-TRV-07] [CL-TRV-08] [CL-TRV-23] resumes a statistics update cut after its miss as its catch-up run, due at the latest occurrence, which it stands for, and runs the task once', async () => {
    const { checkMissedRuns, execute } = await load();
    const calls: Pick<TaskContext, 'now' | 'cursor'>[] = [];
    const update: ScheduledTask = {
      ...statisticsUpdate,
      run: async ({ now, cursor }) => {
        await Promise.resolve();
        calls.push({ now, cursor });
        return { kind: 'done', result: 'succeeded' };
      },
    };
    // It succeeded on the 24th. On the 25th, the owner's run of 14:00 UTC failed at 14:10, and
    // the scheduled run, which waited for it, started at 14:30 and, at work since 14:35, still
    // runs at the check of 21:00, the cut-off plus the margin.
    const scheduled = { taskKey: 'statistics-update', trigger: 'scheduled', passId: PASS } as const;
    const due = (day: number) => ({ dueAt: new Date(nov(day, 14)) });
    const at = (day: number, minute: number) => new Date(nov(day, 14, minute));
    await db.insert(taskRuns).values([
      {
        ...scheduled,
        ...due(24),
        startedAt: at(24, 0),
        finishedAt: at(24, 60),
        result: 'succeeded',
      },
      {
        ...scheduled,
        ...due(25),
        trigger: 'on_demand',
        startedAt: at(25, 0),
        finishedAt: at(25, 10),
        result: 'failed',
      },
      { ...scheduled, ...due(25), startedAt: at(25, 30), progressAt: at(25, 35), cursor: '7' },
    ]);
    const check = await checkMissedRuns(db, [update], nov(25, 21));
    // The pass of the 26th at 15:00 finds it stale, closes it as interrupted and resumes it.
    const passAt = nov(26, 15);
    onTestFinished(installFakeClock(fixedClock(passAt)));
    await execute(db, [update]);
    const runs = await db.select().from(taskRuns).orderBy(asc(taskRuns.id));
    expect({
      check,
      calls,
      runs: runs.slice(2).map(({ dueAt, startedAt, result }) => [dueAt, startedAt, result]),
    }).toStrictEqual({
      check: { ok: true, caughtUp: [] },
      calls: [{ now: passAt, cursor: '7' }],
      runs: [
        [new Date(nov(25, 14)), at(25, 30), 'interrupted'],
        [new Date(nov(26, 14)), new Date(passAt), 'succeeded'],
      ],
    });
  });

  describe('the day of a statistics update', () => {
    const FACTS: UpdateDayFacts = {
      competitionDayOn: toIsoDate('2026-11-24'),
      lastRefreshSeenAt: nov(25, 12, 30),
    };
    const update = { taskKey: 'statistics-update', dueAt: new Date(nov(25, 14)) } as const;
    const started = { startedAt: new Date(nov(25, 14)), passId: PASS } as const;
    const ended = { finishedAt: new Date(nov(25, 15)), result: 'source_late' } as const;

    it('[STA-32] [CL-TRV-23] writes the competition day and the last refresh seen on the running run of that id, and nothing else, no other run of the task touched', async () => {
      const earlier = await insert({ ...update, ...started, ...ended });
      const running = await insert({ ...update, ...started, cursor: '7' });
      const requested = await insert({ ...update, trigger: 'on_demand' });

      await recordUpdateDay(db, running.id, FACTS);

      expect(await allRuns(db)).toStrictEqual([
        earlier,
        {
          ...running,
          competitionDayOn: '2026-11-24',
          lastRefreshSeenAt: new Date(nov(25, 12, 30)),
        },
        requested,
      ]);
    });

    it('[CL-TRV-23] writes no refresh for a source never seen refreshed, in the transaction of its caller', async () => {
      const running = await insert({
        ...update,
        ...started,
        lastRefreshSeenAt: new Date(nov(24, 12, 30)),
      });

      await db.transaction(async (tx) =>
        recordUpdateDay(tx, running.id, { ...FACTS, lastRefreshSeenAt: null }),
      );

      expect(await allRuns(db)).toStrictEqual([
        { ...running, competitionDayOn: '2026-11-24', lastRefreshSeenAt: null },
      ]);
    });

    it('[STA-32] [CL-TRV-23] leaves a run that ended, one that has not started and a run of another task as they are, and the one that runs meanwhile', async () => {
      const finished = await insert({ ...update, ...started, ...ended });
      const requested = await insert({ ...update, trigger: 'on_demand' });
      const purging = await insert(started);
      const running = await insert({ ...update, ...started });

      for (const { id } of [finished, requested, purging]) {
        await recordUpdateDay(db, id, FACTS);
      }

      expect(await allRuns(db)).toStrictEqual([finished, requested, purging, running]);
    });
  });
});
