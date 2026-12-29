import { asc, eq } from 'drizzle-orm';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase, serveTestDatabase, taskRuns } from '@/lib/db';
import { now, toEpochMs } from '@/lib/time';

import { insertUnmappedPlayer } from './factories/players';
import { readsAroundPasses, readsOf, runDueTasks, settle } from './fixed-point';
import { COVERED, LOT_1, PASSES_TIMEOUT_MS, seed } from './fixed-point-test-support';
import { DATABASE_TEST_TIMEOUT_MS } from './timeouts';

import type { Database } from '@/lib/db';
import type { ScheduledTask } from '@/lib/scheduler';
import type { StatsSourceAccess } from '@/lib/stats-source';
import type { EpochMs } from '@/lib/time';

// The passes run the tasks as the hermetic server does, with the fakes for every call that
// leaves the application.
vi.mock(import('@/lib/stats-source'), async (importOriginal) => {
  const original = await importOriginal();
  const access = (): StatsSourceAccess => ({ ok: true, source: original.fakeStatsSource() });
  return { ...original, statsSource: vi.fn(access) };
});
vi.mock(import('@/lib/link-check'), async (importOriginal) => {
  const original = await importOriginal();
  return { ...original, linkCheck: vi.fn(() => original.fakeLinkCheck()) };
});

const YEAR_MS = 31_536_000_000;

/** A database of its own, closed with the test, which the backup of a pass reads through `getDirectDb()`. */
async function openDatabase(): Promise<Database> {
  const database = await createTestDatabase();
  onTestFinished(database.close);
  onTestFinished(serveTestDatabase(database));
  return database.db;
}

describe('the seeds as a fixed point of the tasks', { timeout: PASSES_TIMEOUT_MS }, () => {
  it.each(COVERED)(
    '%s: maps no player to the source, or no pass changes what the screens show',
    async (name) => {
      const db = await openDatabase();
      await seed(db, [name]);

      const { before, after } = await readsAroundPasses(db, LOT_1);

      expect(after).toStrictEqual(before);
    },
  );
});

describe('the passes of the guard', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('run the statistics update that the application registers to its end, the one asked and the one due that day', async () => {
    const db = await openDatabase();
    await seed(db, ['profiled-player']);

    await settle(db, LOT_1);

    await expect(
      db
        .select({ trigger: taskRuns.trigger, result: taskRuns.result })
        .from(taskRuns)
        .where(eq(taskRuns.taskKey, 'statistics-update'))
        .orderBy(asc(taskRuns.id)),
    ).resolves.toStrictEqual([
      { trigger: 'on_demand', result: 'succeeded' },
      { trigger: 'scheduled', result: 'succeeded' },
    ]);
  });

  it('compare every player of one name, not the last one read alone', async () => {
    const db = await openDatabase();
    await insertUnmappedPlayer(db, { displayName: 'Corvin Ashdale' });
    await insertUnmappedPlayer(db, { displayName: 'Corvin Ashdale' });

    const reads = await readsOf(db);

    expect(reads.get('Corvin Ashdale')).toHaveLength(2);
  });

  it('fails, once it has run its most passes, on a task that is due for one pass more', async () => {
    const db = await openDatabase();
    const run = vi.fn<ScheduledTask['run']>();
    run.mockResolvedValue({ kind: 'done', result: 'succeeded' });
    const inAYear = toEpochMs(now() + YEAR_MS);
    const nextDueAt = vi.fn(async (_db: Database, at: EpochMs) => {
      await Promise.resolve();
      return run.mock.calls.length < 21 ? at : inAYear;
    });
    const dueFor21Passes: ScheduledTask = {
      key: 'link-check',
      schedules: [{ kind: 'computed', nextDueAt }],
      run,
    };

    await expect(runDueTasks(db, [dueFor21Passes])).rejects.toThrow('still due after 20 passes');
    expect(run).toHaveBeenCalledTimes(20);
  });
});
