import { asc } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createTestDatabase, taskRuns } from '@/lib/db';
import { DATABASE_TEST_TIMEOUT_MS } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import type { ChunkOutcome, ScheduledTask } from './types';
import type { Database } from '@/lib/db';
import type { FixedClock } from '@/lib/time';

const PROCESS_FAKE = Symbol.for('egoscope.runtime-cache.process-fake');
const MINUTE = 60_000;
// Wednesday 25 November 2026, 22:00 UTC: 23:00 in Paris, the default zone.
const AT = toEpochMs(Date.UTC(2026, 10, 25, 22));
const SUCCEEDED: ChunkOutcome = { kind: 'done', result: 'succeeded' };

/** The scheduler as a deployment loads it, over the process's fake cache. */
async function load() {
  vi.resetModules();
  vi.stubEnv('EGOSCOPE_FAKES', 'runtime-cache');
  vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_test');
  vi.stubGlobal(PROCESS_FAKE, undefined);
  return import('.');
}

describe('the due work of a pass', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let clock: FixedClock;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    clock = fixedClock(AT);
    const restoreClock = installFakeClock(clock);
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  it("[TRV-26] [TRV-30] gives every chunk of a chained run its parent's pass id, in the next pass that goes on with the run and in the pass that resumes it", async () => {
    const { execute } = await load();
    type Call = Readonly<{ taskKey: ScheduledTask['key']; passId: string; cursor: string | null }>;
    const calls: Call[] = [];
    // The news collection at 23:00 in Paris, then detection, chained after it, whose every
    // chunk but its third spends the pass's budget.
    const detectionChunks = 3;
    const registry: ScheduledTask[] = [
      {
        key: 'news-collection',
        schedules: [{ kind: 'daily', times: () => ['23:00'] }],
        run: async ({ passId, cursor }) => {
          await Promise.resolve();
          calls.push({ taskKey: 'news-collection', passId, cursor });
          return SUCCEEDED;
        },
      },
      {
        key: 'detection',
        schedules: [{ kind: 'chained', after: ['news-collection'] }],
        run: async ({ passId, cursor, budget }) => {
          await Promise.resolve();
          calls.push({ taskKey: 'detection', passId, cursor });
          const done = Number(cursor ?? '0') + 1;
          if (done === detectionChunks) {
            return SUCCEEDED;
          }
          clock.advance(budget.endsAt - clock.now());
          return { kind: 'more', cursor: String(done) };
        },
      },
    ];
    const first = await execute(db, registry);
    // Five minutes on, the next pass finds detection still running and goes on with it.
    clock.advance(5 * MINUTE);
    const second = await execute(db, registry);
    // No pass for more than twice the function limit: the next one finds detection stale,
    // closes it as interrupted and resumes it from its cursor.
    clock.advance(11 * MINUTE);
    const third = await execute(db, registry);
    const outcomes = [first, second, third];
    expect(outcomes.map((outcome) => outcome.ok)).toStrictEqual([true, true, true]);
    const passIds = outcomes.map((outcome) => (outcome.ok ? outcome.passId : ''));
    expect(new Set(passIds).size).toBe(3);
    const [passId] = passIds;
    expect(calls).toStrictEqual([
      { taskKey: 'news-collection', passId, cursor: null },
      { taskKey: 'detection', passId, cursor: null },
      { taskKey: 'detection', passId, cursor: '1' },
      { taskKey: 'detection', passId, cursor: '2' },
    ]);
    const runs = await db.select().from(taskRuns).orderBy(asc(taskRuns.id));
    expect(
      runs.map((run) => ({ taskKey: run.taskKey, passId: run.passId, result: run.result })),
    ).toStrictEqual([
      { taskKey: 'news-collection', passId, result: 'succeeded' },
      { taskKey: 'detection', passId, result: 'interrupted' },
      { taskKey: 'detection', passId, result: 'succeeded' },
    ]);
  });

  it('[CL-TRV-23] asks a ready guard once a pass, and once for its plan, while its run waits, and leaves the run waiting for the next pass', async () => {
    const { execute } = await load();
    const checks: number[] = [];
    // The statistics update at 23:00 in Paris, 22:00 UTC, whose source is not ready yet; each
    // check of the source takes a minute.
    const update: ScheduledTask = {
      key: 'statistics-update',
      schedules: [{ kind: 'daily', times: () => ['23:00'] }],
      run: async () => {
        await Promise.resolve();
        return SUCCEEDED;
      },
      readyGuard: {
        probe: 'stats-source-refresh',
        call: async () => {
          await Promise.resolve();
          return { found: true };
        },
        check: async () => {
          await Promise.resolve();
          checks.push(clock.now());
          clock.advance(MINUTE);
          const probe = { kind: 'stats-source-refresh', dueAt: clock.now(), state: {} } as const;
          return { ready: false, probe };
        },
        cutoff: (dueAt) => toEpochMs(dueAt + 5 * 60 * MINUTE),
      },
    };
    await execute(db, [update]);
    const runs = await db.select().from(taskRuns);
    expect({
      checks,
      runs: runs.map(({ trigger, progressAt, result }) => ({ trigger, progressAt, result })),
    }).toStrictEqual({
      // The pass asks the guard once, and the plan that it writes once more.
      checks: [AT, toEpochMs(AT + MINUTE)],
      runs: [{ trigger: 'scheduled', progressAt: null, result: null }],
    });
  });

  it('[TRV-33] [CL-TRV-07] [CL-TRV-23] fails a run whose ready guard throws and starts in the same pass the asked run that waited behind it', async () => {
    const { execute } = await load();
    // The statistics update at 22:55 in Paris, 21:55 UTC, waits for the source since then, and
    // the owner asked for a run at 21:58.
    const update: ScheduledTask = {
      key: 'statistics-update',
      schedules: [{ kind: 'daily', times: () => ['22:55'] }],
      run: async () => {
        await Promise.resolve();
        return SUCCEEDED;
      },
      readyGuard: {
        probe: 'stats-source-refresh',
        call: async () => {
          await Promise.resolve();
          return { found: true };
        },
        check: async () => {
          await Promise.resolve();
          throw new Error('The source could not be read.');
        },
        cutoff: (dueAt) => toEpochMs(dueAt + 5 * 60 * MINUTE),
      },
    };
    const since = new Date(AT - 5 * MINUTE);
    await db.insert(taskRuns).values([
      {
        taskKey: 'statistics-update',
        trigger: 'scheduled',
        dueAt: since,
        startedAt: since,
        passId: '00000000-0000-4000-8000-000000000002',
      },
      { taskKey: 'statistics-update', trigger: 'on_demand', dueAt: new Date(AT - 2 * MINUTE) },
    ]);
    await execute(db, [update]);
    const runs = await db.select().from(taskRuns).orderBy(asc(taskRuns.id));
    expect(
      runs.map(({ trigger, startedAt, result }) => ({ trigger, startedAt, result })),
    ).toStrictEqual([
      { trigger: 'scheduled', startedAt: since, result: 'failed' },
      { trigger: 'on_demand', startedAt: new Date(AT), result: 'succeeded' },
    ]);
  });
});
