import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createTestDatabase, getDb, getDirectDb } from '@/lib/db';
import { DATABASE_TEST_TIMEOUT_MS, noQueryDatabase } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import type { ProbeOutcome, ScheduledTask, TaskProbe } from './types';
import type { NoQueryDatabase } from '@/lib/testing';
import type { WakeProbe } from '@/lib/wake-plan';

vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDb: vi.fn(),
  getDirectDb: vi.fn(),
}));

const PROCESS_FAKE = Symbol.for('egoscope.runtime-cache.process-fake');
const MINUTE = 60_000;
const AT = toEpochMs(Date.UTC(2026, 10, 25, 14));
const at = (minutes: number) => toEpochMs(AT + minutes * MINUTE);
const PROBE: WakeProbe = { kind: 'stats-source-refresh', dueAt: at(-1), state: { version: 'v1' } };
const NEXT_PROBE: WakeProbe = { ...PROBE, dueAt: at(60) };
const POLL: WakeProbe = { kind: 'telegram-polling', dueAt: AT, state: { offset: 12 } };

/** The scheduler as a deployment loads it, over the process's fake cache. */
async function load() {
  vi.resetModules();
  vi.stubEnv('EGOSCOPE_FAKES', 'runtime-cache');
  vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_test');
  vi.stubGlobal(PROCESS_FAKE, undefined);
  const { processFakeRuntimeCache } = await import('@/lib/runtime-cache');
  return {
    fake: processFakeRuntimeCache(),
    wakePlan: await import('@/lib/wake-plan'),
    ...(await import('.')),
  };
}

/** A statistics update whose guard's probe, of `kind`, gives `outcome`, and notes each call. */
function guarded(
  outcome: ProbeOutcome,
  calls: WakeProbe[],
  kind: WakeProbe['kind'] = 'stats-source-refresh',
): ScheduledTask {
  return {
    key: 'statistics-update',
    schedules: [{ kind: 'daily', times: () => ['15:00'] }],
    readyGuard: {
      probe: kind,
      call: async (probe) => {
        await Promise.resolve();
        calls.push(probe);
        return outcome;
      },
      check: async () => {
        await Promise.resolve();
        return { ready: true };
      },
      cutoff: (dueAt) => dueAt,
    },
    run: async () => {
      await Promise.resolve();
      return { kind: 'done', result: 'succeeded' };
    },
  };
}

/** A call of a task's own probe: the probe it was given, and when. */
type OwnCall = Readonly<{ probe: WakeProbe; at: number }>;

/** A task without a ready guard whose own probe, of Telegram's updates, answers by `find`, and notes each call. */
function polling(find: (probe: WakeProbe) => ProbeOutcome, calls: OwnCall[]): ScheduledTask {
  const probe: TaskProbe = {
    kind: 'telegram-polling',
    state: async () => {
      await Promise.resolve();
      return null;
    },
    call: async (planned, instant) => {
      await Promise.resolve();
      calls.push({ probe: planned, at: instant });
      return find(planned);
    },
  };
  return {
    key: 'notification-dispatch',
    schedules: [],
    probe,
    run: async () => {
      await Promise.resolve();
      return { kind: 'done', result: 'succeeded' };
    },
  };
}

describe('the decision of a tick', () => {
  let stub: NoQueryDatabase;

  beforeEach(() => {
    stub = noQueryDatabase();
    vi.mocked(getDb).mockResolvedValue({ ok: true, db: stub.db });
    vi.mocked(getDirectDb).mockResolvedValue({ ok: true, db: stub.db });
    return installFakeClock(fixedClock(AT));
  });

  it('[TRV-13] asks for the database when the plan is missing, unreadable, foreign, older than an hour or due, without a query', async () => {
    const { decide, fake, wakePlan } = await load();
    const plan = {
      computedAt: at(-10),
      entries: [{ task: 'purge', dueAt: at(5) }],
      probes: [],
    } as const;
    const decisions = [await decide([], AT)];
    await fake.set('wake:plan', 'garbled', 60);
    decisions.push(await decide([], AT));
    await fake.set('wake:plan', { ...plan, deploymentId: 'dpl_other' }, 60);
    decisions.push(await decide([], AT));
    await wakePlan.writePlan({ ...plan, computedAt: at(-61) });
    decisions.push(await decide([], AT));
    await wakePlan.writePlan({ ...plan, entries: [{ task: 'purge', dueAt: AT }] });
    decisions.push(await decide([], AT));
    await wakePlan.writePlan(plan);
    decisions.push(await decide([], AT));
    expect(decisions).toStrictEqual([
      { kind: 'database', reason: 'missing' },
      { kind: 'database', reason: 'unreadable' },
      { kind: 'database', reason: 'foreign' },
      { kind: 'database', reason: 'stale' },
      { kind: 'database', reason: 'due' },
      { kind: 'idle' },
    ]);
    expect(stub.attempts()).toStrictEqual([]);
  });

  it("[TRV-13] [CL-TRV-23] makes a due probe without the database: one that finds nothing moves to its next call and keeps the plan's computedAt", async () => {
    const { decide, wakePlan } = await load();
    const calls: WakeProbe[] = [];
    const entries = [{ task: 'statistics-update', dueAt: at(300) }] as const;
    await wakePlan.writePlan({ computedAt: at(-10), entries, probes: [PROBE] });
    const registry = [guarded({ found: false, next: NEXT_PROBE }, calls)];
    const decisions = [await decide(registry, AT), await decide(registry, at(5))];
    expect(decisions).toStrictEqual([{ kind: 'idle' }, { kind: 'idle' }]);
    expect(calls).toStrictEqual([PROBE]);
    expect(await wakePlan.readPlan(AT)).toMatchObject({
      ok: true,
      plan: { computedAt: at(-10), entries, probes: [NEXT_PROBE] },
    });
    expect(stub.attempts()).toStrictEqual([]);
  });

  it('[TRV-13] [CL-TRV-23] asks for the database when a due probe finds work', async () => {
    const { decide, wakePlan } = await load();
    await wakePlan.writePlan({ computedAt: at(-10), entries: [], probes: [PROBE] });
    expect(await decide([guarded({ found: true }, [])], AT)).toStrictEqual({
      kind: 'database',
      reason: 'probe',
    });
    expect(stub.attempts()).toStrictEqual([]);
  });

  it('[TRV-13] [CL-TRV-23] makes a probe through the guard that declares its kind, from its very due instant, and writes the plan back only when a probe moved', async () => {
    const { decide, fake, wakePlan } = await load();
    const poll: WakeProbe = { kind: 'telegram-polling', dueAt: AT, state: { version: 'v1' } };
    const nextPoll: WakeProbe = { ...poll, dueAt: at(60) };
    await wakePlan.writePlan({ computedAt: at(-10), entries: [], probes: [poll] });
    const statsCalls: WakeProbe[] = [];
    const pollCalls: WakeProbe[] = [];
    const registry = [
      guarded({ found: false, next: NEXT_PROBE }, statsCalls),
      guarded({ found: false, next: nextPoll }, pollCalls, 'telegram-polling'),
    ];
    const decisions = [await decide(registry, AT)];
    const writes = [fake.writeCount('wake:plan')];
    // Five minutes on, the polling's next call is still to come: the plan stays as it is.
    decisions.push(await decide(registry, at(5)));
    writes.push(fake.writeCount('wake:plan'));
    expect({ decisions, statsCalls, pollCalls, writes }).toStrictEqual({
      decisions: [{ kind: 'idle' }, { kind: 'idle' }],
      statsCalls: [],
      pollCalls: [poll],
      writes: [2, 2],
    });
    expect(stub.attempts()).toStrictEqual([]);
  });

  it("[TRV-25] [TRV-13] asks for the database and names the task to run when a task's own probe finds work, without a query", async () => {
    const { decide, wakePlan } = await load();
    await wakePlan.writePlan({ computedAt: at(-10), entries: [], probes: [POLL] });
    const calls: OwnCall[] = [];
    expect(await decide([polling(() => ({ found: true }), calls)], AT)).toStrictEqual({
      kind: 'database',
      reason: 'probe',
      request: 'notification-dispatch',
    });
    expect(calls).toStrictEqual([{ probe: POLL, at: AT }]);
    expect(stub.attempts()).toStrictEqual([]);
  });

  it("[TRV-13] makes a task's own probe again at every tick while it finds nothing and stays as it was, and leaves the plan unwritten", async () => {
    const { decide, fake, wakePlan } = await load();
    await wakePlan.writePlan({ computedAt: at(-10), entries: [], probes: [POLL] });
    const calls: OwnCall[] = [];
    const registry = [polling((planned) => ({ found: false, next: planned }), calls)];
    const decisions = [await decide(registry, AT), await decide(registry, at(5))];
    expect({ decisions, calls, writes: fake.writeCount('wake:plan') }).toStrictEqual({
      decisions: [{ kind: 'idle' }, { kind: 'idle' }],
      calls: [
        { probe: POLL, at: AT },
        { probe: POLL, at: at(5) },
      ],
      writes: 1,
    });
    expect(stub.attempts()).toStrictEqual([]);
  });

  it("[TRV-13] writes back a task's own probe that moves, keeps the plan's computedAt, and does not make it again before its instant", async () => {
    const { decide, fake, wakePlan } = await load();
    const entries = [{ task: 'purge', dueAt: at(300) }] as const;
    await wakePlan.writePlan({ computedAt: at(-10), entries, probes: [POLL] });
    const moved: WakeProbe = { ...POLL, dueAt: at(20) };
    const calls: OwnCall[] = [];
    const registry = [polling(() => ({ found: false, next: moved }), calls)];
    const decisions = [await decide(registry, AT), await decide(registry, at(19))];
    expect({ decisions, calls, writes: fake.writeCount('wake:plan') }).toStrictEqual({
      decisions: [{ kind: 'idle' }, { kind: 'idle' }],
      calls: [{ probe: POLL, at: AT }],
      writes: 2,
    });
    expect(await wakePlan.readPlan(at(19))).toMatchObject({
      ok: true,
      plan: { computedAt: at(-10), entries, probes: [moved] },
    });
    await decide(registry, at(20));
    expect(calls).toStrictEqual([
      { probe: POLL, at: AT },
      { probe: moved, at: at(20) },
    ]);
    expect(stub.attempts()).toStrictEqual([]);
  });

  it("[TRV-25] [TRV-13] makes a guard's probe and a task's own probe of one plan each through its declarer, and names no task to run when the guard's finds work", async () => {
    const { decide, wakePlan } = await load();
    await wakePlan.writePlan({ computedAt: at(-10), entries: [], probes: [POLL, PROBE] });
    const guardCalls: WakeProbe[] = [];
    const ownCalls: OwnCall[] = [];
    const registry = [
      polling((planned) => ({ found: false, next: planned }), ownCalls),
      guarded({ found: true }, guardCalls),
    ];
    expect(await decide(registry, AT)).toStrictEqual({ kind: 'database', reason: 'probe' });
    expect({ guardCalls, ownCalls }).toStrictEqual({
      guardCalls: [PROBE],
      ownCalls: [{ probe: POLL, at: AT }],
    });
    expect(stub.attempts()).toStrictEqual([]);
  });

  it("[TRV-13] makes no probe of a kind that neither a guard nor a task's own probe declares, and leaves the plan unwritten", async () => {
    const { decide, fake, wakePlan } = await load();
    await wakePlan.writePlan({ computedAt: at(-10), entries: [], probes: [PROBE] });
    const calls: OwnCall[] = [];
    const decision = await decide([polling(() => ({ found: true }), calls)], AT);
    expect({ decision, calls, writes: fake.writeCount('wake:plan') }).toStrictEqual({
      decision: { kind: 'idle' },
      calls: [],
      writes: 1,
    });
    expect(stub.attempts()).toStrictEqual([]);
  });

  it('[TRV-13] takes for a failing cache only a plan missing within the hour after this instance wrote it, not one that it wrote two hours later, as when the clock moved back, nor an unreadable one', async () => {
    const { decide, fake } = await load();
    const { notePlanWritten } = await import('./decide');
    const decisions = [await decide([], AT)];
    notePlanWritten(at(120));
    decisions.push(await decide([], at(5)));
    notePlanWritten(at(5));
    await fake.set('wake:plan', 'garbled', 60);
    decisions.push(await decide([], at(10)));
    expect(decisions).toStrictEqual([
      { kind: 'database', reason: 'missing' },
      { kind: 'database', reason: 'missing' },
      { kind: 'database', reason: 'unreadable' },
    ]);
    expect(stub.attempts()).toStrictEqual([]);
  });

  it('[TRV-13] allows one database pass an hour per server instance while the cache fails', async () => {
    const { decide, fake } = await load();
    fake.setAvailable(false);
    const decisions = [
      await decide([], AT),
      await decide([], at(5)),
      await decide([], at(59)),
      await decide([], at(60)),
    ];
    expect(decisions).toStrictEqual([
      { kind: 'database', reason: 'unavailable' },
      { kind: 'idle' },
      { kind: 'idle' },
      { kind: 'database', reason: 'unavailable' },
    ]);
    expect(stub.attempts()).toStrictEqual([]);
  });

  it(
    '[TRV-13] takes a plan missing right after this instance wrote it for a failing cache, and falls back to one pass an hour',
    { timeout: DATABASE_TEST_TIMEOUT_MS },
    async () => {
      const { decide, execute, fake } = await load();
      const decisions = [await decide([], AT), await decide([], at(1))];
      const database = await createTestDatabase();
      try {
        await execute(database.db, []);
      } finally {
        await database.close();
      }
      fake.evict('wake:plan');
      decisions.push(await decide([], at(5)), await decide([], at(61)));
      expect(decisions).toStrictEqual([
        { kind: 'database', reason: 'missing' },
        { kind: 'database', reason: 'missing' },
        { kind: 'idle' },
        { kind: 'database', reason: 'missing' },
      ]);
      expect(stub.attempts()).toStrictEqual([]);
    },
  );

  it(
    '[TRV-13] takes a plan missing after a pass whose write of it failed for a plan never written, and checks the database at the next tick',
    { timeout: DATABASE_TEST_TIMEOUT_MS },
    async () => {
      const { decide, execute, fake } = await load();
      const decisions = [await decide([], AT)];
      const database = await createTestDatabase();
      fake.setWritable(false);
      try {
        await execute(database.db, []);
      } finally {
        await database.close();
      }
      decisions.push(await decide([], at(5)));
      expect(decisions).toStrictEqual([
        { kind: 'database', reason: 'missing' },
        { kind: 'database', reason: 'missing' },
      ]);
    },
  );
});
