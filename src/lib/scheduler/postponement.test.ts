// The postponement of an occurrence that waits for another run of its task (TRV-28, TRV-33,
// CL-TRV-07), through the passes of the scheduler.
import { asc, eq, sql } from 'drizzle-orm';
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
// The margin after which an occurrence without a success is missed: two hours by default (H-TRV-07).
const MARGIN = 120 * MINUTE;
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
 * just before it, and what its chunks do: last a minute, spend the pass's budget, stop the
 * function at its first call, or fail its run.
 */
type Beat = Readonly<{
  minutes: number;
  isAsked: boolean;
  chunk: 'short' | 'long' | 'stops' | 'fails';
}>;

// The sequences that one run of the postponement property tries.
const BEAT_SEQUENCES = 30;
// The purge every twenty minutes from 04:00 to 04:40 in Paris, 03:00 to 03:40 UTC, and its
// occurrences from the last one of the 23rd, the latest that has come at 02:50 on the 24th.
// Twenty minutes apart, an occurrence often comes before a pass in which the owner asks for a
// run, and the next pass before the next occurrence.
const EVERY_TWENTY_MINUTES = ['04:00', '04:20', '04:40'];
const OCCURRENCES: readonly number[] = [
  nov(23, 3, 40),
  ...[0, 20, 40].map((minute) => utc(3, minute)),
];
/** The purge's latest occurrence at `at`. */
const latestAt = (at: number) => Math.max(...OCCURRENCES.filter((due) => due <= at));
// Up to six passes from 02:50, each over within five minutes, one to fifteen minutes apart, or,
// one time in four, 100 to 140 minutes apart, so that the margin of two hours after an
// occurrence often ends before a pass: the run check then journals it as missed, and its
// catch-up run, due at 03:40 once that has come, may wait for another run of the task. A pass
// that comes ten minutes or more after one whose chunk spent its budget finds that run's
// progress mark ten minutes old: it closes the run as interrupted and resumes it. A function
// that stops holds the lease for ten minutes, and the pass that takes it over then finds the
// run that it worked on stale, as from a progress mark or a start before it.
const anyMinutes = fc.oneof(
  { arbitrary: fc.integer({ min: 1, max: 15 }), weight: 3 },
  { arbitrary: fc.integer({ min: 100, max: 140 }), weight: 1 },
);
const anyBeats = fc.array(
  fc.record({
    minutes: anyMinutes,
    isAsked: fc.boolean(),
    chunk: fc.constantFrom('short', 'long', 'stops', 'fails'),
  }),
  { minLength: 1, maxLength: 6 },
);

/**
 * Plays `beats` from 02:50 UTC on the 24th: before each pass the clock moves, and the owner may
 * ask for a run of the purge, whose chunks last a minute, spend the pass's budget, or stop the
 * function, whose pass then never ends. Gives the calls of its handler.
 */
async function playBeats(db: Database, api: Api, beats: readonly Beat[]) {
  const clock = fixedClock(utc(2, 50));
  const restore = installFakeClock(clock);
  // Each call of the purge's handler: its run and its instant.
  const calls: { readonly run: number; readonly at: number }[] = [];
  let chunk: Beat['chunk'] = 'short';
  let stopped = Promise.withResolvers<'stopped'>();
  const purge: ScheduledTask = {
    key: 'purge',
    schedules: [{ kind: 'daily', times: () => EVERY_TWENTY_MINUTES }],
    run: async ({ runId, cursor }) => {
      await Promise.resolve();
      calls.push({ run: runId, at: clock.now() });
      if (chunk === 'stops') {
        stopped.resolve('stopped');
        return new Promise<never>(() => undefined);
      }
      clock.advance(chunk === 'long' ? PASS_BUDGET_MS + MINUTE : MINUTE);
      return chunk === 'long'
        ? { kind: 'more', cursor: `${cursor ?? ''}a` }
        : { kind: 'done', result: chunk === 'fails' ? 'failed' : 'succeeded' };
    },
  };
  try {
    for (const beat of beats) {
      clock.advance(beat.minutes * MINUTE);
      chunk = beat.chunk;
      stopped = Promise.withResolvers<'stopped'>();
      await (beat.isAsked ? api.requestRun(db, [purge], 'purge') : Promise.resolve());
      await Promise.race([api.execute(db, [purge]), stopped.promise]);
    }
  } finally {
    restore();
  }
  return { calls };
}

/** What `playBeats` played: the handler's calls. */
type Played = Awaited<ReturnType<typeof playBeats>>;

/**
 * What the journal holds wrong once `calls` are made (TRV-28, TRV-33, CL-TRV-07, CL-TRV-08):
 * the latest occurrence at a call, when later than that of every scheduled run that started
 * before the call, and not journaled as postponed although the call's run does not stand for
 * it, being on demand or due before it, whether that run runs on from an earlier pass, resumes
 * a cut one or was asked; a postponement journaled twice; one that is no occurrence, or whose
 * run is scheduled and due at or after it, which that run stands for; and one whose run had
 * ended when the occurrence came or, for a catch-up run, was missed, or started only after the
 * occurrence's own run.
 */
async function postponementsOf(db: Database, { calls }: Played) {
  const runs = await db.select().from(taskRuns);
  const entries = await db.select().from(journalEntries);
  const misses = await db
    .select({
      dueAt: sql<string>`${journalEntries.messageParams}->>'dueAt'`,
      at: journalEntries.occurredAt,
    })
    .from(journalEntries)
    .where(eq(journalEntries.messageKey, 'task_run_missed'));
  const runOf = (id: number | null) => runs.find((run) => run.id === id);
  const startOf = (id: number | null) => runOf(id)?.startedAt?.getTime() ?? Infinity;
  const endOf = (id: number | null) => runOf(id)?.finishedAt?.getTime() ?? Infinity;
  const scheduledAt = (at: number) =>
    runs.filter((run) => run.trigger === 'scheduled' && startOf(run.id) < at);
  const lastDueAt = (at: number) => Math.max(...scheduledAt(at).map((run) => run.dueAt.getTime()));
  const isStoodFor = (id: number, due: number) => {
    const run = runOf(id);
    return run?.trigger === 'scheduled' && run.dueAt.getTime() >= due;
  };
  const postponed = entries.filter((entry) => entry.messageKey === 'task_run_postponed');
  const dues = postponed.map((entry) => entry.occurredAt.getTime());
  const unjournaled = calls
    .filter(({ run, at }) => latestAt(at) > lastDueAt(at) && !isStoodFor(run, latestAt(at)))
    .map(({ at }) => latestAt(at))
    .filter((due) => !dues.includes(due));
  const isSound = ({ taskRunId, occurredAt }: (typeof postponed)[number]) => {
    const run = runOf(taskRunId);
    const due = occurredAt.getTime();
    const doesHoldBack = run?.trigger === 'on_demand' || (run?.dueAt.getTime() ?? due) < due;
    return doesHoldBack && OCCURRENCES.includes(due);
  };
  const unsound = postponed
    .filter((entry) => !isSound(entry))
    .map((entry) => entry.occurredAt.getTime());
  const twice = dues.filter((due, index) => dues.indexOf(due) !== index);
  // An occurrence waited for the run of its entry when that run had not ended once the
  // occurrence came, or, for a catch-up run, once it was missed, and had started before the
  // occurrence's own run, the first scheduled run due at or after it to start from then: it was
  // running then, or went before that run in a pass, after another run that went first too,
  // such as a resumption (TRV-28, CL-COL-20, CL-TRV-07).
  const missedAt = (due: number) => {
    const miss = misses.find((one) => Number(one.dueAt) === due);
    return miss === undefined ? Infinity : Math.min(due + MARGIN, miss.at.getTime());
  };
  const ownStart = (due: number, from: number) =>
    Math.min(
      ...runs.map(({ id }) =>
        isStoodFor(id, due) && startOf(id) >= from ? startOf(id) : Infinity,
      ),
    );
  const isHeldAt = (id: number | null, due: number, came: number) =>
    startOf(id) < ownStart(due, came) && endOf(id) > came;
  const untrue = postponed
    .map(({ taskRunId, occurredAt }) => [taskRunId, occurredAt.getTime()] as const)
    .filter(([id, due]) => !isHeldAt(id, due, due) && !isHeldAt(id, due, missedAt(due)))
    .map(([, due]) => due);
  return { unjournaled, twice, unsound, untrue };
}

describe('the postponement of an occurrence', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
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

  it('[TRV-28] [CL-TRV-07] journals an occurrence that came while a run ran, though the pass after it finds that run stale, closes it and resumes it first', async () => {
    const database = await createTestDatabase();
    onTestFinished(database.close);
    const { db } = database;
    const { execute } = await load();
    const clock = fixedClock(utc(3, 40));
    onTestFinished(installFakeClock(clock));
    const moveTo = (instant: number) => clock.advance(instant - clock.now());
    const calls: (readonly [number, string | null])[] = [];
    const stopped = Promise.withResolvers<'stopped'>();
    let isBusy = true;
    let isStopping = false;
    // The purge at 04:00 and 04:52 in Paris, 03:00 and 03:52 UTC, whose chunks spend the
    // pass's budget while it is busy, and whose function stops at its call while it stops.
    const purge: ScheduledTask = {
      key: 'purge',
      schedules: [{ kind: 'daily', times: () => ['04:00', '04:52'] }],
      run: async ({ cursor }) => {
        await Promise.resolve();
        calls.push([clock.now(), cursor]);
        if (isStopping) {
          stopped.resolve('stopped');
          return new Promise<never>(() => undefined);
        }
        clock.advance(isBusy ? PASS_BUDGET_MS : MINUTE);
        return isBusy ? { kind: 'more', cursor: 'a' } : { kind: 'done', result: 'succeeded' };
      },
    };
    // The pass of 03:40 starts the run due at 03:00, which writes its cursor at 03:44. The
    // function of the pass of 03:45 stops at its call, and its lease holds until 03:55.
    await execute(db, [purge]);
    moveTo(utc(3, 45));
    isStopping = true;
    const cut = await Promise.race([execute(db, [purge]), stopped.promise]);
    isStopping = false;
    isBusy = false;
    moveTo(utc(3, 50));
    const held = await execute(db, [purge]);
    // The run, running until 03:54, holds back the occurrence of 03:52. The pass of 03:55 takes
    // the lease over, finds the run stale, closes it and resumes it before that occurrence.
    moveTo(utc(3, 55));
    await execute(db, [purge]);
    const runs = await db.select().from(taskRuns).orderBy(asc(taskRuns.id));
    const entries = await db.select().from(journalEntries).orderBy(asc(journalEntries.id));
    expect({
      cut,
      held,
      calls,
      runs: runs.map(({ dueAt, startedAt, result, cursor }) => ({
        dueAt: dueAt.getTime(),
        startedAt: startedAt?.getTime(),
        result,
        cursor,
      })),
      entries: entries.map(({ messageKey, taskRunId, occurredAt }) => ({
        messageKey,
        taskRunId,
        at: occurredAt.getTime(),
      })),
    }).toStrictEqual({
      cut: 'stopped',
      held: { ok: false, error: { kind: 'lease_held' } },
      calls: [
        [utc(3, 40), null],
        [utc(3, 45), 'a'],
        [utc(3, 55), 'a'],
        [utc(3, 56), null],
      ],
      runs: [
        { dueAt: utc(3), startedAt: utc(3, 40), result: 'interrupted', cursor: 'a' },
        { dueAt: utc(3), startedAt: utc(3, 55), result: 'succeeded', cursor: 'a' },
        { dueAt: utc(3, 52), startedAt: utc(3, 56), result: 'succeeded', cursor: null },
      ],
      entries: [
        { messageKey: 'task_run_interrupted', taskRunId: runs[0]?.id, at: utc(3, 55) },
        { messageKey: 'task_run_postponed', taskRunId: runs[1]?.id, at: utc(3, 52) },
        { messageKey: 'task_run_succeeded', taskRunId: runs[1]?.id, at: utc(3, 56) },
        { messageKey: 'task_run_succeeded', taskRunId: runs[2]?.id, at: utc(3, 57) },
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

  it('[TRV-28] [CL-TRV-07] journals an occurrence that came while a run worked through its pass, though that run ends in the same pass and the scheduled run starts right after it', async () => {
    const database = await createTestDatabase();
    onTestFinished(database.close);
    const { db } = database;
    const { execute, requestRun } = await load();
    const clock = fixedClock(nov(23, 3));
    onTestFinished(installFakeClock(clock));
    const moveTo = (instant: number) => clock.advance(instant - clock.now());
    const calls: (readonly [number, TaskContext['trigger'], string | null])[] = [];
    // The purge at 04:00 in Paris, 03:00 UTC, whose chunks take a minute each: an on-demand
    // run writes its cursor twice and ends with its third chunk, a scheduled run with its first.
    const purge: ScheduledTask = {
      key: 'purge',
      schedules: [{ kind: 'daily', times: () => ['04:00'] }],
      run: async ({ trigger, cursor }) => {
        await Promise.resolve();
        calls.push([clock.now(), trigger, cursor]);
        clock.advance(MINUTE);
        return trigger === 'on_demand' && cursor !== 'aa'
          ? { kind: 'more', cursor: `${cursor ?? ''}a` }
          : { kind: 'done', result: 'succeeded' };
      },
    };
    await execute(db, [purge]);
    // On the 24th the owner asks at 02:58, before the occurrence of 03:00. The pass of 02:58
    // starts the on-demand run, which works through 03:00 and ends at 03:01, within the pass's
    // budget; the scheduled run due at 03:00 starts then, in the same pass.
    moveTo(utc(2, 58));
    await requestRun(db, [purge], 'purge');
    await execute(db, [purge]);
    const runs = await db.select().from(taskRuns).orderBy(asc(taskRuns.id));
    const entries = await db.select().from(journalEntries).orderBy(asc(journalEntries.id));
    expect({
      calls: calls.slice(1),
      runs: runs.map(({ trigger, dueAt, startedAt, finishedAt }) => ({
        trigger,
        dueAt: dueAt.getTime(),
        startedAt: startedAt?.getTime(),
        finishedAt: finishedAt?.getTime(),
      })),
      entries: entries.map(({ messageKey, taskRunId, occurredAt }) => ({
        messageKey,
        taskRunId,
        at: occurredAt.getTime(),
      })),
    }).toStrictEqual({
      calls: [
        [utc(2, 58), 'on_demand', null],
        [utc(2, 59), 'on_demand', 'a'],
        [utc(3), 'on_demand', 'aa'],
        [utc(3, 1), 'scheduled', null],
      ],
      runs: [
        {
          trigger: 'scheduled',
          dueAt: nov(23, 3),
          startedAt: nov(23, 3),
          finishedAt: nov(23, 3, 1),
        },
        { trigger: 'on_demand', dueAt: utc(2, 58), startedAt: utc(2, 58), finishedAt: utc(3, 1) },
        { trigger: 'scheduled', dueAt: utc(3), startedAt: utc(3, 1), finishedAt: utc(3, 2) },
      ],
      // The occurrence of 03:00 waited for the on-demand run from 03:00 to 03:01.
      entries: [
        { messageKey: 'task_run_succeeded', taskRunId: runs[0]?.id, at: nov(23, 3, 1) },
        { messageKey: 'task_run_succeeded', taskRunId: runs[1]?.id, at: utc(3, 1) },
        { messageKey: 'task_run_postponed', taskRunId: runs[1]?.id, at: utc(3) },
        { messageKey: 'task_run_succeeded', taskRunId: runs[2]?.id, at: utc(3, 2) },
      ],
    });
  });

  it('[TRV-28] [TRV-31] [CL-TRV-07] [CL-TRV-08] journals no postponement for a catch-up run due at the occurrence of the last scheduled run, which failed, when the on-demand run before it ended by the miss', async () => {
    const database = await createTestDatabase();
    onTestFinished(database.close);
    const { db } = database;
    // The sequence that the property found: the purge's first run succeeds at 02:52; its run
    // of 03:40 fails at 04:46; the owner's run, asked at 04:59, fails at 05:00, when 03:00 is
    // missed; the catch-up run then starts at once, due at 03:40, and waited for no run.
    const played = await playBeats(db, await load(), [
      { minutes: 1, isAsked: false, chunk: 'short' },
      { minutes: 113, isAsked: false, chunk: 'fails' },
      { minutes: 13, isAsked: true, chunk: 'fails' },
    ]);
    const runs = await db.select().from(taskRuns).orderBy(asc(taskRuns.id));
    const entries = await db.select().from(journalEntries).orderBy(asc(journalEntries.id));
    expect({
      runs: runs.map((run) => [
        run.trigger,
        run.dueAt.getTime(),
        run.startedAt?.getTime(),
        run.finishedAt?.getTime(),
        run.result,
      ]),
      entries: entries.flatMap(({ messageKey, occurredAt }) =>
        /^task_run_(?:postponed|missed)$/u.test(messageKey)
          ? [[messageKey, occurredAt.getTime()]]
          : [],
      ),
      faults: await postponementsOf(db, played),
    }).toStrictEqual({
      runs: [
        ['scheduled', nov(23, 3, 40), utc(2, 51), utc(2, 52), 'succeeded'],
        ['scheduled', utc(3, 40), utc(4, 45), utc(4, 46), 'failed'],
        ['on_demand', utc(4, 59), utc(4, 59), utc(5), 'failed'],
        ['scheduled', utc(3, 40), utc(5), utc(5, 1), 'failed'],
      ],
      entries: [['task_run_missed', utc(5)]],
      faults: { unjournaled: [], twice: [], unsound: [], untrue: [] },
    });
  });

  it('[TRV-28] [TRV-33] [CL-TRV-07] [CL-TRV-08] journals once, as postponed, the latest occurrence that another run of the task holds back, one that runs on, resumes a cut one or was asked, and none that came after that run ended, through random passes, requests, long chunks, failed runs, functions that stop, passes that find a run stale and missed occurrences', async () => {
    const database = await createTestDatabase();
    onTestFinished(database.close);
    const { db } = database;
    const api = await load();
    const tables = sql.raw('task_runs, journal_entries, incidents, outbox_facts, scheduler_lease');
    const property = fc.asyncProperty(anyBeats, async (beats) => {
      await db.execute(sql`truncate ${tables} restart identity cascade`);
      const played = await playBeats(db, api, beats);
      expect(await postponementsOf(db, played)).toStrictEqual({
        unjournaled: [],
        twice: [],
        unsound: [],
        untrue: [],
      });
    });
    await expect(fc.assert(property, { numRuns: BEAT_SEQUENCES })).resolves.toBeUndefined();
  });
});
