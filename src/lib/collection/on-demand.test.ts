import { randomUUID } from 'node:crypto';

import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase, taskRuns } from '@/lib/db';
import { DATABASE_TEST_TIMEOUT_MS } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import type { Database } from '@/lib/db';
import type { ScheduledTask } from '@/lib/scheduler';
import type { TaskKey } from '@/lib/wake-plan';

vi.mock(import('next/server'), () => ({ after: vi.fn() }));

const PROCESS_FAKE = Symbol.for('egoscope.runtime-cache.process-fake');
const AT = toEpochMs(Date.UTC(2026, 10, 20, 22));
const MINUTE_MS = 60_000;

/** A task of the registry that the caller composes. */
const task = (key: TaskKey): ScheduledTask => ({
  key,
  schedules: [{ kind: 'daily', times: () => ['07:00'] }],
  run: async () => {
    await Promise.resolve();
    return { kind: 'done', result: 'succeeded' };
  },
});
const REGISTRY = [task('news-collection'), task('detection')];

/** The on-demand collection as a deployment loads it, over the process's fake cache. */
async function load() {
  vi.resetModules();
  vi.stubEnv('EGOSCOPE_FAKES', 'runtime-cache');
  vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_test');
  vi.stubGlobal(PROCESS_FAKE, undefined);
  return import('./on-demand');
}

describe('an on-demand collection', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let loaded: Awaited<ReturnType<typeof load>>;

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(AT)));
    loaded = await load();
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
  }, DATABASE_TEST_TIMEOUT_MS);

  /** A run of `taskKey` in the pass `passId`, started `minutesAgo` before AT, still running unless finished. */
  async function runOf(
    taskKey: TaskKey,
    passId: string,
    { minutesAgo, isFinished = false }: Readonly<{ minutesAgo: number; isFinished?: boolean }>,
  ) {
    const at = new Date(AT - minutesAgo * MINUTE_MS);
    const end = isFinished ? { finishedAt: new Date(AT), result: 'succeeded' as const } : {};
    const run = { taskKey, trigger: 'scheduled' as const, dueAt: at, startedAt: at, passId };
    await db.insert(taskRuns).values({ ...run, ...end });
  }

  const ask = async () => loaded.requestOnDemand(db, REGISTRY);

  it('[COL-14] [CL-COL-20] [TRV-33] asks the scheduler for one run of the collection, a repeated request changing nothing', async () => {
    expect([await ask(), await ask()]).toStrictEqual([
      { ok: true, deferred: false },
      { ok: true, deferred: false },
    ]);
    const requested = await db
      .select({ task: taskRuns.taskKey, dueAt: taskRuns.dueAt, startedAt: taskRuns.startedAt })
      .from(taskRuns)
      .where(eq(taskRuns.trigger, 'on_demand'));
    expect(requested).toStrictEqual([
      { task: 'news-collection', dueAt: new Date(AT), startedAt: null },
    ]);
  });

  it('[CL-COL-20] is refused while the registry holds no collection', async () => {
    expect(await loaded.requestOnDemand(db, [task('detection')])).toStrictEqual({
      ok: false,
      error: { kind: 'inactive_task' },
    });
  });

  it('[CL-COL-20] [TRV-28] is deferred while a collection runs', async () => {
    await runOf('news-collection', randomUUID(), { minutesAgo: 1 });
    expect(await ask()).toStrictEqual({ ok: true, deferred: true });
  });

  it('[CL-COL-20] [TRV-26] is deferred while the detection of the latest collection’s pass runs, whatever other tasks run', async () => {
    const pass = randomUUID();
    await runOf('news-collection', randomUUID(), { minutesAgo: 120, isFinished: true });
    await runOf('news-collection', pass, { minutesAgo: 10, isFinished: true });
    await runOf('detection', pass, { minutesAgo: 5 });
    await runOf('purge', randomUUID(), { minutesAgo: 1 });
    expect(await ask()).toStrictEqual({ ok: true, deferred: true });
  });

  it('[CL-COL-20] is not deferred by a detection of an older pass, a finished one, or another task in the latest pass', async () => {
    const older = randomUUID();
    const latest = randomUUID();
    await runOf('news-collection', older, { minutesAgo: 120, isFinished: true });
    await runOf('detection', older, { minutesAgo: 110 });
    await runOf('news-collection', latest, { minutesAgo: 10, isFinished: true });
    await runOf('purge', latest, { minutesAgo: 5 });
    expect(await ask()).toStrictEqual({ ok: true, deferred: false });
    await db.delete(taskRuns).where(eq(taskRuns.passId, older));
    await runOf('detection', latest, { minutesAgo: 5, isFinished: true });
    expect(await ask()).toStrictEqual({ ok: true, deferred: false });
  });
});
