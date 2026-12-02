import { asc, sql } from 'drizzle-orm';
import fc from 'fast-check';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase, journalEntries, taskRuns } from '@/lib/db';
import { DATABASE_TEST_TIMEOUT_MS } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { PASS_BUDGET_MS } from './limits';

import type { ScheduledTask, TaskContext } from './types';
import type { Database } from '@/lib/db';

// An on-demand run asked in a test starts no pass of its own.
vi.mock(import('next/server'), () => ({ after: vi.fn() }));

const PROCESS_FAKE = Symbol.for('egoscope.runtime-cache.process-fake');
const MINUTE = 60_000;
const PASS = '00000000-0000-4000-8000-000000000002';
/** An instant of November 2026 in UTC, by its day, its hour and its minute. */
const nov = (day: number, hour: number, minute = 0) =>
  toEpochMs(Date.UTC(2026, 10, day, hour, minute));
/** An instant of 24 November 2026 in UTC, by its hour and its minute. */
const utc = (hour: number, minute = 0) => nov(24, hour, minute);

/** The scheduler as a deployment loads it, over the process's fake cache. */
async function load() {
  vi.resetModules();
  vi.stubEnv('EGOSCOPE_FAKES', 'runtime-cache');
  vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_test');
  vi.stubGlobal(PROCESS_FAKE, undefined);
  return import('.');
}

type Api = Awaited<ReturnType<typeof load>>;
/**
 * A pass of the postponement property: the minutes before it, whether the owner asks for a run
 * just before it, and whether its chunks spend the pass's budget.
 */
type Beat = Readonly<{ minutes: number; isAsked: boolean; isLong: boolean }>;
/** A call of the purge's handler: its run, its instant, and that of its pass. */
type BeatCall = Readonly<{ run: number; at: number; passAt: number }>;

// The sequences that one run of the postponement property tries.
const BEAT_SEQUENCES = 30;
// The purge every twenty minutes from 04:00 to 04:40 in Paris, 03:00 to 03:40 UTC, and its
// occurrences from the last one of the 23rd, the latest that has come at 02:55 on the 24th.
// Twenty minutes apart, an occurrence often comes before a pass in which the owner asks for a
// run, and the next pass before the next occurrence.
const EVERY_TWENTY_MINUTES = ['04:00', '04:20', '04:40'];
const OCCURRENCES: readonly number[] = [
  nov(23, 3, 40),
  ...[0, 20, 40].map((minute) => utc(3, minute)),
];
/** The purge's latest occurrence at `at`. */
const latestAt = (at: number) => Math.max(...OCCURRENCES.filter((due) => due <= at));
// Up to eight passes one to ten minutes apart from 02:55, each over within five minutes: the
// last one by 04:50, before the margin of 03:00 ends, so that no occurrence is missed.
const anyBeats = fc.array(
  fc.record({
    minutes: fc.integer({ min: 1, max: 10 }),
    isAsked: fc.boolean(),
    isLong: fc.boolean(),
  }),
  { minLength: 1, maxLength: 8 },
);

/**
 * Plays `beats` from 02:55 UTC on the 24th: before each pass the clock moves, and the owner may
 * ask for a run of the purge, whose chunks last a minute or spend the pass's budget. Gives the
 * calls of its handler.
 */
async function playBeats(db: Database, api: Api, beats: readonly Beat[]) {
  const clock = fixedClock(utc(2, 55));
  const restore = installFakeClock(clock);
  const calls: BeatCall[] = [];
  let beat = { passAt: clock.now(), isLong: false };
  const purge: ScheduledTask = {
    key: 'purge',
    schedules: [{ kind: 'daily', times: () => EVERY_TWENTY_MINUTES }],
    run: async ({ runId, cursor }) => {
      await Promise.resolve();
      calls.push({ run: runId, at: clock.now(), passAt: beat.passAt });
      clock.advance(beat.isLong ? PASS_BUDGET_MS + MINUTE : MINUTE);
      return beat.isLong
        ? { kind: 'more', cursor: `${cursor ?? ''}a` }
        : { kind: 'done', result: 'succeeded' };
    },
  };
  try {
    for (const { minutes, isAsked, isLong } of beats) {
      clock.advance(minutes * MINUTE);
      beat = { passAt: clock.now(), isLong };
      await (isAsked ? api.requestRun(db, [purge], 'purge') : Promise.resolve());
      await api.execute(db, [purge]);
    }
  } finally {
    restore();
  }
  return calls;
}

/**
 * What the journal holds wrong once `calls` are made (TRV-28, TRV-33, CL-TRV-07): the latest
 * occurrence at a call of a run that started before the call's pass, when later than that of
 * every scheduled run that had started, and not journaled as postponed; a postponement
 * journaled twice; and one that is no occurrence, or whose run is scheduled and due at or after
 * it, which that run stands for.
 */
async function postponementsOf(db: Database, calls: readonly BeatCall[]) {
  const runs = await db.select().from(taskRuns);
  const entries = await db.select().from(journalEntries);
  const startOf = (id: number | null) =>
    runs.find((run) => run.id === id)?.startedAt?.getTime() ?? Infinity;
  const scheduledAt = (at: number) =>
    runs.filter((run) => run.trigger === 'scheduled' && startOf(run.id) < at);
  const lastDueAt = (at: number) => Math.max(...scheduledAt(at).map((run) => run.dueAt.getTime()));
  const postponed = entries.filter((entry) => entry.messageKey === 'task_run_postponed');
  const dues = postponed.map((entry) => entry.occurredAt.getTime());
  const unjournaled = calls
    .filter(({ run, at, passAt }) => startOf(run) < passAt && latestAt(at) > lastDueAt(at))
    .map(({ at }) => latestAt(at))
    .filter((due) => !dues.includes(due));
  const isSound = ({ taskRunId, occurredAt }: (typeof postponed)[number]) => {
    const run = runs.find((one) => one.id === taskRunId);
    const due = occurredAt.getTime();
    const doesHoldBack = run?.trigger === 'on_demand' || (run?.dueAt.getTime() ?? due) < due;
    return doesHoldBack && OCCURRENCES.includes(due);
  };
  const unsound = postponed
    .filter((entry) => !isSound(entry))
    .map((entry) => entry.occurredAt.getTime());
  const twice = dues.filter((due, index) => dues.indexOf(due) !== index);
  return { unjournaled, twice, unsound };
}

describe("a task's turn", { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[TRV-28] [CL-TRV-07] journals a postponed occurrence once, though the run it waits for is closed as interrupted and resumed meanwhile', async () => {
    const database = await createTestDatabase();
    onTestFinished(database.close);
    const { db } = database;
    const { execute } = await load();
    const clock = fixedClock(utc(14, 50));
    onTestFinished(installFakeClock(clock));
    const moveTo = (instant: number) => clock.advance(instant - clock.now());
    let isBusy = true;
    // The purge at 04:00 and 16:00 in Paris, 03:00 and 15:00 UTC, whose chunks spend the
    // pass's budget while it is busy.
    const purge: ScheduledTask = {
      key: 'purge',
      schedules: [{ kind: 'daily', times: () => ['04:00', '16:00'] }],
      run: async ({ cursor }) => {
        await Promise.resolve();
        clock.advance(isBusy ? PASS_BUDGET_MS + MINUTE : MINUTE);
        return isBusy
          ? { kind: 'more', cursor: `${cursor ?? ''}a` }
          : { kind: 'done', result: 'succeeded' };
      },
    };
    // The run due at 03:00 starts at 14:50 and runs at 15:00, when the next occurrence comes.
    await execute(db, [purge]);
    moveTo(utc(15));
    await execute(db, [purge]);
    // No pass for eleven minutes: the run is closed as interrupted and resumed, and the
    // resumption still runs at the next pass.
    moveTo(utc(15, 16));
    await execute(db, [purge]);
    moveTo(utc(15, 21));
    isBusy = false;
    await execute(db, [purge]);
    const runs = await db.select().from(taskRuns).orderBy(asc(taskRuns.id));
    const entries = await db.select().from(journalEntries).orderBy(asc(journalEntries.id));
    expect({
      runs: runs.map(({ dueAt, result, cursor }) => ({ dueAt: dueAt.getTime(), result, cursor })),
      entries: entries.map(({ messageKey, taskRunId, occurredAt }) => ({
        messageKey,
        taskRunId,
        at: occurredAt.getTime(),
      })),
    }).toStrictEqual({
      runs: [
        { dueAt: utc(3), result: 'interrupted', cursor: 'aa' },
        { dueAt: utc(3), result: 'succeeded', cursor: 'aaa' },
        { dueAt: utc(15), result: 'succeeded', cursor: null },
      ],
      entries: [
        { messageKey: 'task_run_postponed', taskRunId: runs[0]?.id, at: utc(15) },
        { messageKey: 'task_run_interrupted', taskRunId: runs[0]?.id, at: utc(15, 16) },
        { messageKey: 'task_run_succeeded', taskRunId: runs[1]?.id, at: utc(15, 22) },
        { messageKey: 'task_run_succeeded', taskRunId: runs[2]?.id, at: utc(15, 23) },
      ],
    });
  });

  it('[TRV-28] [CL-TRV-07] journals no postponement of the occurrence that the running scheduled run of a computed task stands for', async () => {
    const database = await createTestDatabase();
    onTestFinished(database.close);
    const { db } = database;
    const { execute } = await load();
    const clock = fixedClock(utc(10));
    onTestFinished(installFakeClock(clock));
    let isDone = false;
    // A link check due at 10:00 UTC until its run ends, whose first chunk spends the pass's budget.
    const check: ScheduledTask = {
      key: 'link-check',
      schedules: [
        {
          kind: 'computed',
          nextDueAt: async () => {
            await Promise.resolve();
            return isDone ? null : utc(10);
          },
        },
      ],
      run: async ({ cursor }) => {
        await Promise.resolve();
        isDone = cursor !== null;
        clock.advance(isDone ? MINUTE : PASS_BUDGET_MS + MINUTE);
        return isDone ? { kind: 'done', result: 'succeeded' } : { kind: 'more', cursor: 'c' };
      },
    };
    // The run outlives the pass of 10:00, and the pass of 10:08, its occurrence still due, ends it.
    await execute(db, [check]);
    clock.advance(3 * MINUTE);
    await execute(db, [check]);
    const runs = await db.select().from(taskRuns).orderBy(asc(taskRuns.id));
    const entries = await db.select().from(journalEntries).orderBy(asc(journalEntries.id));
    expect({
      runs: runs.map(({ dueAt, startedAt, cursor, result }) => ({
        dueAt: dueAt.getTime(),
        startedAt: startedAt?.getTime(),
        cursor,
        result,
      })),
      entries: entries.map(({ messageKey, taskRunId, occurredAt }) => ({
        messageKey,
        taskRunId,
        at: occurredAt.getTime(),
      })),
    }).toStrictEqual({
      runs: [{ dueAt: utc(10), startedAt: utc(10), cursor: 'c', result: 'succeeded' }],
      entries: [{ messageKey: 'task_run_succeeded', taskRunId: runs[0]?.id, at: utc(10, 9) }],
    });
  });

  it('[TRV-28] [TRV-33] [CL-TRV-07] journals each occurrence that an on-demand run holds back, the one that came before it was asked and the next one, then starts the scheduled run', async () => {
    const database = await createTestDatabase();
    onTestFinished(database.close);
    const { db } = database;
    const { execute, requestRun } = await load();
    const clock = fixedClock(nov(23, 3, 30));
    onTestFinished(installFakeClock(clock));
    const moveTo = (instant: number) => clock.advance(instant - clock.now());
    let isBusy = false;
    // The purge at 04:00 and 04:30 in Paris, 03:00 and 03:30 UTC, whose chunks spend the
    // pass's budget while it is busy.
    const purge: ScheduledTask = {
      key: 'purge',
      schedules: [{ kind: 'daily', times: () => ['04:00', '04:30'] }],
      run: async ({ cursor }) => {
        await Promise.resolve();
        clock.advance(isBusy ? PASS_BUDGET_MS + MINUTE : MINUTE);
        return isBusy
          ? { kind: 'more', cursor: `${cursor ?? ''}a` }
          : { kind: 'done', result: 'succeeded' };
      },
    };
    await execute(db, [purge]);
    // On the 24th the owner asks for a run at 03:01, after the occurrence of 03:00 and before
    // the pass that would start it: the on-demand run starts first and outlives its pass.
    moveTo(utc(3, 1));
    isBusy = true;
    const asked = await requestRun(db, [purge], 'purge');
    await execute(db, [purge]);
    // It still runs at the passes of 03:08 and 03:20, and at that of 03:31, after the
    // occurrence of 03:30, in which it ends.
    for (const instant of [utc(3, 8), utc(3, 20), utc(3, 31)]) {
      moveTo(instant);
      isBusy = instant < utc(3, 30);
      await execute(db, [purge]);
    }
    const runs = await db.select().from(taskRuns).orderBy(asc(taskRuns.id));
    const entries = await db.select().from(journalEntries).orderBy(asc(journalEntries.id));
    expect({
      asked,
      runs: runs.map(({ trigger, dueAt, startedAt, result }) => ({
        trigger,
        dueAt: dueAt.getTime(),
        startedAt: startedAt?.getTime(),
        result,
      })),
      entries: entries.map(({ messageKey, taskRunId, occurredAt }) => ({
        messageKey,
        taskRunId,
        at: occurredAt.getTime(),
      })),
    }).toStrictEqual({
      asked: { ok: true, deferred: false },
      runs: [
        {
          trigger: 'scheduled',
          dueAt: nov(23, 3, 30),
          startedAt: nov(23, 3, 30),
          result: 'succeeded',
        },
        { trigger: 'on_demand', dueAt: utc(3, 1), startedAt: utc(3, 1), result: 'succeeded' },
        // The scheduled run stands for both occurrences, due at the later one.
        { trigger: 'scheduled', dueAt: utc(3, 30), startedAt: utc(3, 32), result: 'succeeded' },
      ],
      entries: [
        { messageKey: 'task_run_succeeded', taskRunId: runs[0]?.id, at: nov(23, 3, 31) },
        { messageKey: 'task_run_postponed', taskRunId: runs[1]?.id, at: utc(3) },
        { messageKey: 'task_run_postponed', taskRunId: runs[1]?.id, at: utc(3, 30) },
        { messageKey: 'task_run_succeeded', taskRunId: runs[1]?.id, at: utc(3, 32) },
        { messageKey: 'task_run_succeeded', taskRunId: runs[2]?.id, at: utc(3, 33) },
      ],
    });
  });

  it("[TRV-26] [TRV-28] [TRV-33] keeps the scheduled run of a chained task that an on-demand run asked meanwhile holds back, journals it postponed and starts it after, under its parent's pass id", async () => {
    const database = await createTestDatabase();
    onTestFinished(database.close);
    const { db } = database;
    const { execute, requestRun } = await load();
    const clock = fixedClock(utc(10));
    onTestFinished(installFakeClock(clock));
    let isDue = true;
    let isBusy = true;
    // The news collection, due at 10:00 UTC until it has run.
    const collection: ScheduledTask = {
      key: 'news-collection',
      schedules: [
        {
          kind: 'computed',
          nextDueAt: async () => {
            await Promise.resolve();
            return isDue ? utc(10) : null;
          },
        },
      ],
      run: async () => {
        await Promise.resolve();
        isDue = false;
        return { kind: 'done', result: 'succeeded' };
      },
    };
    // Detection, chained to the collection, whose chunks spend the pass's budget while it is busy.
    const detection: ScheduledTask = {
      key: 'detection',
      schedules: [{ kind: 'chained', after: ['news-collection'] }],
      run: async () => {
        await Promise.resolve();
        clock.advance(isBusy ? PASS_BUDGET_MS + MINUTE : MINUTE);
        return isBusy ? { kind: 'more', cursor: 'b' } : { kind: 'done', result: 'succeeded' };
      },
    };
    const registry = [collection, detection];
    // The owner asks for detection at 10:00: the pass runs the collection, then the on-demand
    // run, which outlives it, and the pass of 10:08 ends it.
    const asked = await requestRun(db, registry, 'detection');
    const first = await execute(db, registry);
    clock.advance(3 * MINUTE);
    isBusy = false;
    await execute(db, registry);
    const runs = await db.select().from(taskRuns).orderBy(asc(taskRuns.id));
    const entries = await db.select().from(journalEntries).orderBy(asc(journalEntries.id));
    const passId = runs[1]?.passId;
    expect({
      asked,
      first,
      runs: runs.map(({ taskKey, trigger, dueAt, startedAt, parentRunId, passId: id, result }) => ({
        taskKey,
        trigger,
        dueAt: dueAt.getTime(),
        startedAt: startedAt?.getTime(),
        parentRunId,
        passId: id,
        result,
      })),
      entries: entries.map(({ messageKey, taskRunId, occurredAt }) => ({
        messageKey,
        taskRunId,
        at: occurredAt.getTime(),
      })),
    }).toStrictEqual({
      asked: { ok: true, deferred: false },
      first: { ok: true, passId },
      runs: [
        {
          taskKey: 'detection',
          trigger: 'on_demand',
          dueAt: utc(10),
          startedAt: utc(10),
          parentRunId: null,
          passId,
          result: 'succeeded',
        },
        {
          taskKey: 'news-collection',
          trigger: 'scheduled',
          dueAt: utc(10),
          startedAt: utc(10),
          parentRunId: null,
          passId,
          result: 'succeeded',
        },
        // The scheduled run, due at the collection's end, which the on-demand run did not replace.
        {
          taskKey: 'detection',
          trigger: 'scheduled',
          dueAt: utc(10),
          startedAt: utc(10, 9),
          parentRunId: runs[1]?.id,
          passId,
          result: 'succeeded',
        },
      ],
      entries: [
        { messageKey: 'task_run_succeeded', taskRunId: runs[1]?.id, at: utc(10) },
        { messageKey: 'task_run_postponed', taskRunId: runs[0]?.id, at: utc(10) },
        { messageKey: 'task_run_succeeded', taskRunId: runs[0]?.id, at: utc(10, 9) },
        { messageKey: 'task_run_succeeded', taskRunId: runs[2]?.id, at: utc(10, 10) },
      ],
    });
  });

  it('[TRV-28] [TRV-30] [CA-TRV-09] [CL-TRV-23] resumes a cut statistics update from its cursor before it starts the on-demand run asked meanwhile, neither of them waiting for the source', async () => {
    const database = await createTestDatabase();
    onTestFinished(database.close);
    const { db } = database;
    const { execute, requestRun } = await load();
    const clock = fixedClock(utc(14, 10));
    onTestFinished(installFakeClock(clock));
    const calls: Pick<TaskContext, 'trigger' | 'cursor'>[] = [];
    let checks = 0;
    // The statistics update at 15:00 in Paris, 14:00 UTC, whose source has not refreshed.
    const update: ScheduledTask = {
      key: 'statistics-update',
      schedules: [{ kind: 'daily', times: () => ['15:00'] }],
      readyGuard: {
        probe: 'stats-source-refresh',
        call: async () => {
          await Promise.resolve();
          return { found: true };
        },
        check: async (_db, _run, at) => {
          await Promise.resolve();
          checks += 1;
          const dueAt = toEpochMs(at + 60 * MINUTE);
          return {
            ready: false,
            probe: { kind: 'stats-source-refresh', dueAt, state: {} },
          } as const;
        },
        cutoff: (dueAt) => toEpochMs(dueAt + 5 * 60 * MINUTE),
      },
      run: async ({ trigger, cursor }) => {
        await Promise.resolve();
        calls.push({ trigger, cursor });
        return { kind: 'done', result: 'succeeded' };
      },
    };
    // The day's run began its work, wrote its cursor at 14:04, then its function stopped.
    await db.insert(taskRuns).values({
      taskKey: 'statistics-update',
      trigger: 'scheduled',
      dueAt: new Date(utc(14)),
      startedAt: new Date(utc(14)),
      progressAt: new Date(utc(14, 4)),
      passId: PASS,
      competitionDayOn: '2026-11-23',
      cursor: 's',
    });
    const asked = await requestRun(db, [update], 'statistics-update');
    // The pass of 14:20 finds the run without progress for twice the function limit.
    clock.advance(10 * MINUTE);
    await execute(db, [update]);
    const runs = await db.select().from(taskRuns).orderBy(asc(taskRuns.id));
    expect({
      asked,
      calls,
      checks,
      runs: runs.map(({ trigger, dueAt, startedAt, competitionDayOn, cursor, result }) => ({
        trigger,
        dueAt: dueAt.getTime(),
        startedAt: startedAt?.getTime(),
        competitionDayOn,
        cursor,
        result,
      })),
    }).toStrictEqual({
      asked: { ok: true, deferred: true },
      calls: [
        { trigger: 'scheduled', cursor: 's' },
        { trigger: 'on_demand', cursor: null },
      ],
      checks: 0,
      runs: [
        {
          trigger: 'scheduled',
          dueAt: utc(14),
          startedAt: utc(14),
          competitionDayOn: '2026-11-23',
          cursor: 's',
          result: 'interrupted',
        },
        {
          trigger: 'on_demand',
          dueAt: utc(14, 10),
          startedAt: utc(14, 20),
          competitionDayOn: null,
          cursor: null,
          result: 'succeeded',
        },
        {
          trigger: 'scheduled',
          dueAt: utc(14),
          startedAt: utc(14, 20),
          competitionDayOn: '2026-11-23',
          cursor: 's',
          result: 'succeeded',
        },
      ],
    });
  });

  it('[TRV-28] [TRV-33] [CL-TRV-07] journals once, as postponed, the latest occurrence that a pass finds held back by a run still running, on demand or scheduled, through random passes, requests and long chunks', async () => {
    const database = await createTestDatabase();
    onTestFinished(database.close);
    const { db } = database;
    const api = await load();
    const tables = sql.raw('task_runs, journal_entries, incidents, outbox_facts, scheduler_lease');
    const property = fc.asyncProperty(anyBeats, async (beats) => {
      await db.execute(sql`truncate ${tables} restart identity cascade`);
      const calls = await playBeats(db, api, beats);
      expect(await postponementsOf(db, calls)).toStrictEqual({
        unjournaled: [],
        twice: [],
        unsound: [],
      });
    });
    await expect(fc.assert(property, { numRuns: BEAT_SEQUENCES })).resolves.toBeUndefined();
  });
});
