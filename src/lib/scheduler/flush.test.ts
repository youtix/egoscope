import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase, journalEntries, quotaUsage, taskRuns } from '@/lib/db';
import { DATABASE_TEST_TIMEOUT_MS, noQueryDatabase } from '@/lib/testing';
import { toEpochMs } from '@/lib/time';

import type { Database } from '@/lib/db';

const PROCESS_FAKE = Symbol.for('egoscope.runtime-cache.process-fake');
const MINUTE = 60_000;
// Wednesday 25 November 2026, 10:00 UTC.
const AT = Date.UTC(2026, 10, 25, 10);
const at = (minutes: number) => toEpochMs(AT + minutes * MINUTE);
const PASS = '00000000-0000-4000-8000-000000000004';

/** The flush as a deployment loads it, over the process's fake cache. */
async function load() {
  vi.resetModules();
  vi.stubEnv('EGOSCOPE_FAKES', 'runtime-cache');
  vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_test');
  vi.stubGlobal(PROCESS_FAKE, undefined);
  const { processFakeRuntimeCache } = await import('@/lib/runtime-cache');
  return {
    fake: processFakeRuntimeCache(),
    wakePlan: await import('@/lib/wake-plan'),
    ...(await import('./flush')),
  };
}

describe('the counters flush', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    return database.close;
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[CL-TRV-25] journals an attempt that another instance writes after a pass, though older than those journaled, and no attempt twice', async () => {
    const { flushCounters, wakePlan } = await load();
    await wakePlan.bumpCounter({ attempt: 'refused_trigger' }, at(0))();
    await wakePlan.bumpCounter({ attempt: 'refused_trigger' }, at(2))();
    await flushCounters(db);
    // Another instance writes its buffer late: a refusal of 10:00:30, and a stranger's
    // update in a private conversation at 10:02, the instant of a refusal journaled.
    const late = toEpochMs(at(0) + MINUTE / 2);
    await wakePlan.bumpCounter({ attempt: 'refused_trigger' }, late)();
    await wakePlan.bumpCounter({ attempt: 'private' }, at(2))();
    await flushCounters(db);
    // A drain that raced a write gives attempts back: none is journaled again.
    await wakePlan.bumpCounter({ attempt: 'refused_trigger' }, at(0))();
    await wakePlan.bumpCounter({ attempt: 'private' }, at(2))();
    await flushCounters(db);
    const entries = await db
      .select({
        messageKey: journalEntries.messageKey,
        occurredAt: journalEntries.occurredAt,
        params: journalEntries.messageParams,
      })
      .from(journalEntries)
      .orderBy(asc(journalEntries.occurredAt), asc(journalEntries.id));
    expect(entries).toStrictEqual([
      { messageKey: 'trigger_refused', occurredAt: new Date(at(0)), params: {} },
      { messageKey: 'trigger_refused', occurredAt: new Date(late), params: {} },
      { messageKey: 'trigger_refused', occurredAt: new Date(at(2)), params: {} },
      {
        messageKey: 'telegram_update_ignored',
        occurredAt: new Date(at(2)),
        params: { conversation: 'private' },
      },
    ]);
  });

  it('[CL-TRV-25] journals once the count of the attempts beyond those kept one by one, though a drain gives it back', async () => {
    const { flushCounters, fake } = await load();
    const none = { tags: '', deltas: [] };
    const beyond = { kind: 'refused_trigger', count: 3, firstAt: at(-3), lastAt: at(-1) };
    const counters = { attempts: none, beyond: [beyond], probeCalls: none };
    await fake.set('wake:counters', counters, 3600);
    await flushCounters(db);
    await fake.set('wake:counters', counters, 3600);
    await flushCounters(db);
    const counted = await db
      .select({ params: journalEntries.messageParams })
      .from(journalEntries)
      .where(eq(journalEntries.messageKey, 'trigger_refusals_counted'));
    expect(counted).toStrictEqual([{ params: { count: 3, firstAt: at(-3), lastAt: at(-1) } }]);
  });

  it('[CL-TRV-25] journals once the count of the updates beyond those kept one by one, of every kind of conversation, at the last of them, though a drain gives it back', async () => {
    const { flushCounters, fake } = await load();
    const none = { tags: '', deltas: [] };
    const beyond = [
      { kind: 'private', count: 3, firstAt: at(-5), lastAt: at(-1) },
      { kind: 'group', count: 2, firstAt: at(-4), lastAt: at(-3) },
    ];
    const counters = { attempts: none, beyond, probeCalls: none };
    await fake.set('wake:counters', counters, 3600);
    await flushCounters(db);
    await fake.set('wake:counters', counters, 3600);
    await flushCounters(db);
    const entries = await db
      .select({ messageKey: journalEntries.messageKey, params: journalEntries.messageParams })
      .from(journalEntries);
    expect(entries).toStrictEqual([
      {
        messageKey: 'telegram_updates_counted',
        params: {
          privateCount: 3,
          groupCount: 2,
          channelCount: 0,
          firstAt: at(-5),
          lastAt: at(-1),
        },
      },
    ]);
  });

  /** A scheduled statistics update of the 25th that started on time and waits for the source. */
  async function insertWaitingRun() {
    const [row] = await db
      .insert(taskRuns)
      .values({
        taskKey: 'statistics-update',
        trigger: 'scheduled',
        dueAt: new Date(AT),
        startedAt: new Date(AT),
        passId: PASS,
      })
      .returning({ id: taskRuns.id });
    if (row === undefined) {
      throw new Error('The run was not inserted.');
    }
    return row.id;
  }

  const probeCountOf = async (id: number) => {
    const [row] = await db
      .select({ probeCount: taskRuns.probeCount })
      .from(taskRuns)
      .where(eq(taskRuns.id, id));
    return row?.probeCount;
  };

  const quotaCalls = async () => {
    const rows = await db.select({ used: quotaUsage.used }).from(quotaUsage);
    return rows.reduce((sum, row) => sum + row.used, 0);
  };

  it('[CL-TRV-23] [CL-TRV-25] adds the probe calls that two flushes drain to the run that waits, as the quota counts them', async () => {
    const { flushCounters, wakePlan } = await load();
    const id = await insertWaitingRun();
    await wakePlan.bumpCounter({ probeCall: 'statsSource' }, at(1))();
    await wakePlan.bumpCounter({ probeCall: 'statsSource' }, at(2))();
    await flushCounters(db);
    expect(await probeCountOf(id)).toBe(2);
    expect(await quotaCalls()).toBe(2);
    for (const minutes of [3, 4, 5]) {
      await wakePlan.bumpCounter({ probeCall: 'statsSource' }, at(minutes))();
    }
    await flushCounters(db);
    expect(await probeCountOf(id)).toBe(5);
    expect(await quotaCalls()).toBe(5);
  });

  it('[CL-TRV-23] [CL-TRV-25] leaves the count and the quota as they were when the transaction fails, and the drained calls lost', async () => {
    onTestFinished(() => {
      vi.doUnmock(import('@/lib/quotas'));
    });
    vi.doMock(import('@/lib/quotas'), async (importOriginal) => ({
      ...(await importOriginal()),
      recordProbeCalls: async () => {
        await Promise.resolve();
        throw new Error('The quota usage was refused.');
      },
    }));
    const { flushCounters, fake, wakePlan } = await load();
    const id = await insertWaitingRun();
    await wakePlan.bumpCounter({ probeCall: 'statsSource' }, at(1))();
    await expect(flushCounters(db)).rejects.toThrow('The quota usage was refused.');
    expect(await probeCountOf(id)).toBeNull();
    expect(await quotaCalls()).toBe(0);
    expect(await fake.get('wake:counters')).toStrictEqual({ ok: true, value: null });
  });

  it('[CL-TRV-25] makes no query when the cache counted nothing', async () => {
    const { flushCounters, fake } = await load();
    const none = { tags: '', deltas: [] };
    await fake.set('wake:counters', { attempts: none, beyond: [], probeCalls: none }, 3600);
    const stub = noQueryDatabase();
    await flushCounters(stub.db);
    expect(stub.attempts()).toStrictEqual([]);
  });
});
