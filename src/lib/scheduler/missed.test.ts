import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createTestDatabase, incidents, journalEntries, taskRuns } from '@/lib/db';
import { DATABASE_TEST_TIMEOUT_MS } from '@/lib/testing';
import { toEpochMs } from '@/lib/time';

import { factsOf } from './missed';

import type { Span } from './missed';
import type { ScheduledTask, TaskRunResult, TaskSchedule } from './types';
import type { Database } from '@/lib/db';
import type { EpochMs } from '@/lib/time';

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

// The statistics update at 15:00 in Paris, 14:00 UTC in winter, which waits for the source
// until its cut-off five hours later.
const statisticsUpdate: ScheduledTask = {
  ...task('statistics-update', [{ kind: 'daily', times: () => ['15:00'] }]),
  readyGuard: {
    probe: 'stats-source-refresh',
    call: answer({ found: true }),
    check: answer({ ready: true }),
    cutoff: (dueAt) => toEpochMs(dueAt + 5 * HOUR),
  },
};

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

  it("[CL-TRV-23] takes the day's run of a task with a ready guard that starts at the occurrence plus the margin for in time, and one that starts a millisecond later for missed", async () => {
    const { checkMissedRuns } = await load();
    // The statistics update, and a copy of it, at 14:00 UTC: each starts at 16:00 UTC, the end
    // of the two hours' margin, the copy a millisecond later, and succeeds half an hour later.
    const copy: ScheduledTask = { ...statisticsUpdate, key: 'game-tracking' };
    const marginEnd = nov(25, 16);
    const late = toEpochMs(marginEnd + 1);
    await insertRuns(
      (['statistics-update', 'game-tracking'] as const).flatMap((taskKey) => [
        { taskKey, dueAt: nov(24, 14), result: 'succeeded' as const },
        {
          taskKey,
          dueAt: nov(25, 14),
          startedAt: taskKey === 'game-tracking' ? late : marginEnd,
          finishedAt: nov(25, 16, 30),
          result: 'succeeded' as const,
        },
      ]),
    );
    const check = await checkMissedRuns(db, [statisticsUpdate, copy], nov(25, 21));
    expect({ check, misses: await missesOf(), incidents: await incidentsOf() }).toStrictEqual({
      check: { ok: true, caughtUp: [] },
      misses: [{ task: 'game-tracking', dueAt: nov(25, 14) }],
      // The copy's late success stands for its catch-up run and closes "task not run" at once.
      incidents: [{ kind: 'task_not_run', causeKey: 'game-tracking', isClosed: true }],
    });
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

  it("[TRV-26] [TRV-31] [CL-TRV-08] judges no failed run of a parent as a chained task's occurrence, nor an instant that the owner computes where the check of its task starts, a millisecond before its last success's occurrence", async () => {
    const { checkMissedRuns } = await load();
    // The news collection, which has no time of its own, succeeded at 05:59 UTC on the 24th,
    // and detection after it at 06:00; it failed on the 25th from 08:59 to 09:00 UTC. The
    // recalculation's success of the 24th, due at 06:00 UTC, ended at 09:00, and its owner
    // computes a millisecond before 06:00 UTC, where the check of its runs starts.
    const ownersInstant = toEpochMs(nov(24, 6) - 1);
    const registry = [
      task('news-collection', [{ kind: 'daily', times: () => [] }]),
      task('detection', [{ kind: 'chained', after: ['news-collection'] }]),
      task('recalculation', [{ kind: 'computed', nextDueAt: answer(ownersInstant) }]),
    ];
    await insertRuns([
      { taskKey: 'news-collection', dueAt: nov(24, 5, 59), result: 'succeeded' },
      { taskKey: 'detection', dueAt: nov(24, 6), result: 'succeeded' },
      { taskKey: 'recalculation', dueAt: nov(24, 6), finishedAt: nov(24, 9), result: 'succeeded' },
      { taskKey: 'news-collection', dueAt: nov(25, 8, 59), result: 'failed' },
    ]);
    const check = await checkMissedRuns(db, registry, nov(25, 12));
    expect({ check, misses: await missesOf() }).toStrictEqual({
      check: { ok: true, caughtUp: [] },
      misses: [],
    });
  });
});

describe('what the runs that the run check read say of the last miss', () => {
  const span = (trigger: Span['trigger'], hour: number, result: Span['result']): Span => ({
    task: 'statistics-update',
    trigger,
    start: nov(25, hour),
    end: result === null ? null : nov(25, hour, 30),
    result,
  });
  const lastMiss = { dueAt: nov(25, 14), journaledAt: nov(25, 21) };

  it('[TRV-33] [CL-TRV-08] [CL-TRV-23] counts only scheduled runs for the last scheduled start, and for the last start of an ended run of the day only a scheduled one that ended uncut', () => {
    expect([
      // A scheduled run that failed, then the owner's run, which failed too.
      factsOf([span('scheduled', 14, 'failed'), span('on_demand', 17, 'failed')], lastMiss),
      // A success, then a scheduled run that a pass found stale and closed as interrupted.
      factsOf([span('scheduled', 13, 'succeeded'), span('scheduled', 15, 'interrupted')], lastMiss),
      // A success, then a scheduled run that still runs.
      factsOf([span('scheduled', 13, 'succeeded'), span('scheduled', 15, null)], lastMiss),
    ]).toStrictEqual([
      {
        lastMiss,
        lastScheduledStartedAt: nov(25, 14),
        lastSuccessStartedAt: null,
        lastScheduledEndStartedAt: nov(25, 14),
      },
      {
        lastMiss,
        lastScheduledStartedAt: nov(25, 15),
        lastSuccessStartedAt: nov(25, 13),
        lastScheduledEndStartedAt: nov(25, 13),
      },
      {
        lastMiss,
        lastScheduledStartedAt: nov(25, 15),
        lastSuccessStartedAt: nov(25, 13),
        lastScheduledEndStartedAt: nov(25, 13),
      },
    ]);
  });
});
