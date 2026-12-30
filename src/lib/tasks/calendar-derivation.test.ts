import assert from 'node:assert/strict';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { processDerivations } from '@/lib/calendar-events';
import {
  calendarDerivationRequests,
  createTestDatabase,
  serveTestDatabase,
  taskRuns,
} from '@/lib/db';
import { err, ok } from '@/lib/result';
import { DATABASE_TEST_TIMEOUT_MS } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { reactInOrder, runCalendarDerivation } from './calendar-derivation';

import type { DerivationDrop, DerivationReactions } from '@/lib/calendar-events';
import type { Database, Transaction } from '@/lib/db';
import type { TaskContext } from '@/lib/scheduler';

/** What `after` takes: a promise, or a callback that Next.js calls once the response is sent. */
type AfterTask = Promise<unknown> | (() => unknown);

const scheduled = vi.hoisted(() => ({ after: vi.fn<(task: AfterTask) => void>() }));
vi.mock(import('next/server'), async (importOriginal) => ({
  ...(await importOriginal()),
  after: scheduled.after,
}));

// The derivation itself runs as it is; the mock only lets a test see its calls and refuse once.
// @ts-expect-error -- a mock holds one instance of the generic `processDerivations`, whose error type it can only state as unknown.
vi.mock(import('@/lib/calendar-events'), async (importOriginal) => {
  const original = await importOriginal();
  return { ...original, processDerivations: vi.fn(original.processDerivations) };
});

const PROCESS_FAKE = Symbol.for('egoscope.runtime-cache.process-fake');
const SECOND = 1000;
const HOUR = 3_600_000;
// Wednesday 2 December 2026, 01:00 UTC.
const AT = toEpochMs(Date.UTC(2026, 11, 2, 1));
const PASS = '00000000-0000-4000-8000-000000000003';
const DROP: DerivationDrop = {
  eventId: 41,
  caseId: 7,
  reason: 'date_changed',
  followsOwnerChange: true,
};

/** The scheduler and the registry as a deployment loads them, over the process's fake cache. */
async function load() {
  vi.resetModules();
  vi.stubEnv('EGOSCOPE_FAKES', 'runtime-cache');
  vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_test');
  vi.stubGlobal(PROCESS_FAKE, undefined);
  const { requestRun } = await import('@/lib/scheduler');
  const { PRODUCTION_HANDLERS, registry } = await import('./registry');
  const { notYetImplemented } = await import('./not-yet-implemented');
  return { requestRun, PRODUCTION_HANDLERS, registry, notYetImplemented };
}

/** Runs `task` as Next.js does once the response is sent. */
async function runAfterResponse(task: AfterTask | undefined): Promise<void> {
  await (typeof task === 'function' ? task() : task);
}

describe('the calendar derivation task', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    vi.mocked(processDerivations).mockClear();
    scheduled.after.mockClear();
    const database = await createTestDatabase();
    db = database.db;
    const restoreClock = installFakeClock(fixedClock(AT));
    // The backup of an on-demand pass reads it through `getDirectDb()`.
    const restoreRegistry = serveTestDatabase(database);
    return async () => {
      restoreRegistry();
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  /** A full request, pending since the clock's instant. */
  const requestFull = async () =>
    db.insert(calendarDerivationRequests).values({
      kind: 'full',
      cause: 'type_validated',
      followsOwnerChange: false,
      requestedAt: new Date(AT),
    });

  /** A task run of the derivation, and the context that the scheduler gives its handler. */
  async function contextOf(endsAt: number): Promise<TaskContext> {
    const [run] = await db
      .insert(taskRuns)
      .values({
        taskKey: 'calendar-derivation',
        trigger: 'scheduled',
        dueAt: new Date(AT),
        startedAt: new Date(AT),
        passId: PASS,
      })
      .returning({ id: taskRuns.id });
    return {
      db,
      now: AT,
      budget: { endsAt: toEpochMs(endsAt) },
      passId: PASS,
      cursor: null,
      trigger: 'scheduled',
      runId: run?.id ?? 0,
    };
  }

  it('[CL-TAX-19] [TRV-30] ends as succeeded when no request is due, and runs the derivation with its budget and its task run', async () => {
    const context = await contextOf(AT + HOUR);
    expect(await runCalendarDerivation(context)).toStrictEqual({
      kind: 'done',
      result: 'succeeded',
    });
    expect(vi.mocked(processDerivations)).toHaveBeenCalledOnce();
    const call = vi.mocked(processDerivations).mock.calls[0];
    assert.ok(call);
    const [derivationContext, react] = call;
    expect(derivationContext.db).toBe(db);
    expect({
      deadline: derivationContext.deadline,
      taskRunId: derivationContext.taskRunId,
    }).toStrictEqual({
      deadline: AT + HOUR,
      taskRunId: context.runId,
    });
    expect(react).toBeTypeOf('function');
  });

  it('[CL-TAX-19] [TRV-30] runs a pending request to its end and deletes it', async () => {
    await requestFull();
    expect(await runCalendarDerivation(await contextOf(AT + HOUR))).toStrictEqual({
      kind: 'done',
      result: 'succeeded',
    });
    expect(await db.$count(calendarDerivationRequests)).toBe(0);
  });

  it('[CL-TAX-19] [TRV-30] goes on with the next chunk when the budget ends while a request is left, the request staying', async () => {
    await requestFull();
    expect(await runCalendarDerivation(await contextOf(AT))).toStrictEqual({
      kind: 'more',
      cursor: 'request',
    });
    expect(await db.$count(calendarDerivationRequests)).toBe(1);
  });

  it('[CL-TAX-19] [TRV-30] ends as failed when a reaction refuses, never as a success', async () => {
    vi.mocked(processDerivations).mockResolvedValueOnce(err('refused'));
    expect(await runCalendarDerivation(await contextOf(AT + HOUR))).toStrictEqual({
      kind: 'done',
      result: 'failed',
    });
  });

  /** Runs `run` in a transaction of its own. */
  async function inTransaction(run: (tx: Transaction) => Promise<unknown>): Promise<void> {
    await db.transaction(async (tx) => {
      await run(tx);
    });
  }

  describe('the composition of the reactions', () => {
    it('[CL-TEL-21] gives ok at once for no reaction', async () => {
      await inTransaction(async (tx) => {
        expect(await reactInOrder([])(tx, DROP)).toStrictEqual(ok(undefined));
      });
    });

    it('[CL-TEL-21] calls each reaction in the list order with the same transaction and drop', async () => {
      const calls: string[] = [];
      const reaction = (name: string) =>
        vi.fn<DerivationReactions<string>>(async () => {
          await Promise.resolve();
          calls.push(name);
          return ok(undefined);
        });
      const first = reaction('first');
      const second = reaction('second');
      await inTransaction(async (tx) => {
        expect(await reactInOrder([first, second])(tx, DROP)).toStrictEqual(ok(undefined));
        expect(first).toHaveBeenCalledExactlyOnceWith(tx, DROP);
        expect(second).toHaveBeenCalledExactlyOnceWith(tx, DROP);
      });
      expect(calls).toStrictEqual(['first', 'second']);
    });

    it('[CL-TEL-21] stops at the first error and gives it, calling no later reaction', async () => {
      const first = vi.fn<DerivationReactions<string>>(async () => {
        await Promise.resolve();
        return err('first refused');
      });
      const second = vi.fn<DerivationReactions<string>>(async () => {
        await Promise.resolve();
        return err('second refused');
      });
      await inTransaction(async (tx) => {
        expect(await reactInOrder([first, second])(tx, DROP)).toStrictEqual(err('first refused'));
      });
      expect(second).not.toHaveBeenCalled();
    });

    it('[CL-TEL-21] gives the error of a later reaction after the earlier ones ran', async () => {
      const first = vi.fn<DerivationReactions<string>>(async () => {
        await Promise.resolve();
        return ok(undefined);
      });
      const second = vi.fn<DerivationReactions<string>>(async () => {
        await Promise.resolve();
        return err('second refused');
      });
      await inTransaction(async (tx) => {
        expect(await reactInOrder([first, second])(tx, DROP)).toStrictEqual(err('second refused'));
      });
      expect(first).toHaveBeenCalledOnce();
    });
  });

  describe('on demand', () => {
    // A clock that moves one second on at each read, so that a pass whose task never ends its
    // run, as it would if the handler answered `more` for a request that is done, spends its
    // budget and the test fails on what the run recorded, instead of the pass never ending.
    beforeEach(() => {
      let at: number = AT;
      return installFakeClock({
        now: () => {
          at += SECOND;
          return toEpochMs(at);
        },
      });
    });

    it('[TRV-33] [CL-TAX-19] processes the pending request in the run that requestRun starts after the response', async () => {
      await requestFull();
      const { requestRun, registry, PRODUCTION_HANDLERS, notYetImplemented } = await load();
      // Without the statistics update, due in the same pass, which asks for a derivation of its own.
      const tasks = registry(1, {
        ...PRODUCTION_HANDLERS,
        'statistics-update': { run: notYetImplemented },
      });
      expect(await requestRun(db, tasks, 'calendar-derivation')).toStrictEqual({
        ok: true,
        deferred: false,
      });
      expect(await db.$count(calendarDerivationRequests)).toBe(1);
      await runAfterResponse(scheduled.after.mock.calls[0]?.[0]);
      expect(await db.$count(calendarDerivationRequests)).toBe(0);
      const runs = await db.select().from(taskRuns);
      expect(
        runs
          .filter(({ taskKey }) => taskKey === 'calendar-derivation')
          .map(({ trigger, result }) => ({ trigger, result })),
      ).toStrictEqual([{ trigger: 'on_demand', result: 'succeeded' }]);
    });

    it('[TRV-33] [TRV-26] refuses the run while the task is still the placeholder, the request untouched', async () => {
      await requestFull();
      const { requestRun, registry, PRODUCTION_HANDLERS, notYetImplemented } = await load();
      const placeholder = registry(1, {
        ...PRODUCTION_HANDLERS,
        'calendar-derivation': { run: notYetImplemented },
      });
      expect(await requestRun(db, placeholder, 'calendar-derivation')).toStrictEqual({
        ok: false,
        error: { kind: 'inactive_task' },
      });
      expect(scheduled.after).not.toHaveBeenCalled();
      expect(await db.$count(calendarDerivationRequests)).toBe(1);
    });
  });
});

describe('the derivation reactions of a build', () => {
  const spy = vi.fn<DerivationReactions>();

  /** The reactions list of a build whose active lot is `lot`. */
  async function reactionsAt(lot: '1' | '2') {
    vi.resetModules();
    vi.stubEnv('EGOSCOPE_LOT', lot);
    return import('./calendar-derivation');
  }

  it('[CL-TEL-21] is empty in a Lot 1 build, whatever the list it is given', async () => {
    const lot1 = await reactionsAt('1');
    expect(lot1.derivationReactions([spy])).toStrictEqual([]);
    expect(lot1.derivationReactions()).toStrictEqual([]);
  });

  it('[CL-TEL-21] holds the reactions of the Lot 2 modules in a Lot 2 build, none while the slots are empty', async () => {
    const lot2 = await reactionsAt('2');
    expect(lot2.derivationReactions([spy])).toStrictEqual([spy]);
    expect(lot2.derivationReactions()).toStrictEqual([]);
  });
});

// Lot 2 reactions: the tests of the derivation reactions that the Lot 2 task adds (module map 1.10).
