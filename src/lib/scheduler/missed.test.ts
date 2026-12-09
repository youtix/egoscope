import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createTestDatabase, incidents, journalEntries, taskRuns } from '@/lib/db';
import { DATABASE_TEST_TIMEOUT_MS } from '@/lib/testing';
import { toEpochMs } from '@/lib/time';

import type { ScheduledTask, TaskRunResult, TaskSchedule } from './types';
import type { Database } from '@/lib/db';
import type { EpochMs } from '@/lib/time';

const PROCESS_FAKE = Symbol.for('egoscope.runtime-cache.process-fake');
const MINUTE = 60_000;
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

/** A call that answers `value` on a later turn, as a real one does. */
const answer =
  <T>(value: T) =>
  async (): Promise<T> => {
    await Promise.resolve();
    return value;
  };

const task = (key: ScheduledTask['key'], schedules: readonly TaskSchedule[]): ScheduledTask => ({
  key,
  schedules,
  run: answer({ kind: 'done', result: 'succeeded' }),
});

// The purge at 04:00 in Paris, 03:00 UTC in winter.
const purge = task('purge', [{ kind: 'daily', times: () => ['04:00'] }]);

describe('the judgement of the run check', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  type Run = Readonly<{
    taskKey: ScheduledTask['key'];
    dueAt: EpochMs;
    startedAt?: EpochMs;
    finishedAt?: EpochMs;
    result: TaskRunResult;
  }>;
  let db: Database;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    return database.close;
  }, DATABASE_TEST_TIMEOUT_MS);

  const insertRuns = async (runs: readonly Run[]) => {
    await db.insert(taskRuns).values(
      runs.map((run) => {
        const startedAt = run.startedAt ?? run.dueAt;
        return {
          taskKey: run.taskKey,
          trigger: 'scheduled' as const,
          dueAt: new Date(run.dueAt),
          startedAt: new Date(startedAt),
          finishedAt: new Date(run.finishedAt ?? startedAt + MINUTE),
          result: run.result,
          passId: PASS,
        };
      }),
    );
  };
  const missesOf = async () => {
    const entries = await db
      .select({ params: journalEntries.messageParams })
      .from(journalEntries)
      .where(eq(journalEntries.messageKey, 'task_run_missed'))
      .orderBy(asc(journalEntries.id));
    return entries.map(({ params }) => params);
  };
  const incidentsOf = async () => {
    const opened = await db.select().from(incidents).orderBy(asc(incidents.id));
    return opened.map(({ kind, causeKey, closedAt }) => ({
      kind,
      causeKey,
      isClosed: closedAt !== null,
    }));
  };

  it('[TRV-31] [CL-TRV-08] takes a success that ends at the occurrence plus the margin for in time, and one that ends a millisecond later for missed', async () => {
    const { checkMissedRuns } = await load();
    // The purge and the backup at 04:00 in Paris, 03:00 UTC: each runs from its occurrence to
    // 05:00 UTC, the end of the two hours' margin, the backup a millisecond longer.
    const backup = task('backup', [{ kind: 'daily', times: () => ['04:00'] }]);
    const marginEnd = nov(25, 5);
    const late = toEpochMs(marginEnd + 1);
    await insertRuns([
      { taskKey: 'purge', dueAt: nov(25, 3), finishedAt: marginEnd, result: 'succeeded' },
      { taskKey: 'backup', dueAt: nov(25, 3), finishedAt: late, result: 'succeeded' },
    ]);
    await checkMissedRuns(db, [purge, backup], nov(25, 10));
    expect(await missesOf()).toStrictEqual([{ task: 'backup', dueAt: nov(25, 3) }]);
    // The backup's late success stands for its catch-up run and closes "task not run" at once.
    expect(await incidentsOf()).toStrictEqual([
      { kind: 'task_not_run', causeKey: 'backup', isClosed: true },
    ]);
  });

  it('[TRV-31] [CL-TRV-08] judges an occurrence of a chained or an owner-computed task at the very end of its margin, and not a millisecond before', async () => {
    const { checkMissedRuns } = await load();
    // Detection follows the news collection's success, from 08:59 to 09:00 UTC, and the
    // recalculation's owner computes 09:00 UTC: with the two hours' margin, both are judged
    // from 11:00 UTC.
    const registry = [
      task('detection', [{ kind: 'chained', after: ['news-collection'] }]),
      task('recalculation', [{ kind: 'computed', nextDueAt: answer(nov(25, 9)) }]),
    ];
    await insertRuns([
      { taskKey: 'detection', dueAt: nov(24, 6), result: 'succeeded' },
      { taskKey: 'recalculation', dueAt: nov(24, 6), result: 'succeeded' },
      { taskKey: 'news-collection', dueAt: nov(25, 8, 59), result: 'succeeded' },
    ]);
    const marginEnd = nov(25, 11);
    const checks = [
      await checkMissedRuns(db, registry, toEpochMs(marginEnd - 1)),
      await checkMissedRuns(db, registry, marginEnd),
    ];
    expect(checks).toStrictEqual([
      { ok: true, caughtUp: [] },
      { ok: true, caughtUp: ['detection', 'recalculation'] },
    ]);
    expect(await missesOf()).toStrictEqual([
      { task: 'detection', dueAt: nov(25, 9) },
      { task: 'recalculation', dueAt: nov(25, 9) },
    ]);
  });
});
