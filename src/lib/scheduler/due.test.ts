import { and, asc, eq, sql } from 'drizzle-orm';
import fc from 'fast-check';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase, journalEntries, schedulerLease, taskRuns } from '@/lib/db';
import { DATABASE_TEST_TIMEOUT_MS } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { PASS_BUDGET_MS } from './limits';

import type { RunRow } from './runs';
import type { ScheduledTask } from './types';
import type { Database } from '@/lib/db';
import type { FixedClock } from '@/lib/time';
import type { TaskKey } from '@/lib/wake-plan';

// An on-demand run asked in a test starts no pass of its own.
vi.mock(import('next/server'), () => ({ after: vi.fn() }));

const PROCESS_FAKE = Symbol.for('egoscope.runtime-cache.process-fake');
const MINUTE = 60_000;
const PASS = '00000000-0000-4000-8000-000000000002';
/** An instant of November 2026 in UTC, by its day, its hour and its minute. */
const nov = (day: number, hour: number, minute = 0) =>
  toEpochMs(Date.UTC(2026, 10, day, hour, minute));
// Tuesday 24 November 2026, 10:00 UTC, 11:00 in Paris, the default zone.
const AT = nov(24, 10);

/** The scheduler and the wake plan as a deployment loads them, over the process's fake cache. */
async function load() {
  vi.resetModules();
  vi.stubEnv('EGOSCOPE_FAKES', 'runtime-cache');
  vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_test');
  vi.stubGlobal(PROCESS_FAKE, undefined);
  return { wakePlan: await import('@/lib/wake-plan'), ...(await import('.')) };
}

/** The hour and minute of an instant in UTC, or null. */
const hm = (date: Date | null) => date?.toISOString().slice(11, 16) ?? null;

/**
 * The news collection at `times` in Paris and detection chained to it, each chunk a minute,
 * on a database of their own on Wednesday 25 November at 03:12 UTC: the collection due at
 * 03:00 ran a minute, and detection's run for it wrote its cursor at 03:02, then its function
 * stopped (TRV-30). Gives what passes at given instants and detection's calls.
 */
async function cutDetection(times: readonly string[]) {
  const database = await createTestDatabase();
  onTestFinished(database.close);
  const { db } = database;
  const api = await load();
  const clock = fixedClock(nov(25, 3, 12));
  onTestFinished(installFakeClock(clock));
  const detectionCalls: { run: number; cursor: string | null }[] = [];
  const aMinute =
    (key: TaskKey): ScheduledTask['run'] =>
    async ({ runId, cursor }) => {
      await Promise.resolve();
      if (key === 'detection') {
        detectionCalls.push({ run: runId, cursor });
      }
      clock.advance(MINUTE);
      return { kind: 'done', result: 'succeeded' };
    };
  const registry: ScheduledTask[] = [
    {
      key: 'news-collection',
      schedules: [{ kind: 'daily', times: () => times }],
      run: aMinute('news-collection'),
    },
    {
      key: 'detection',
      schedules: [{ kind: 'chained', after: ['news-collection'] }],
      run: aMinute('detection'),
    },
  ];
  const ran = { trigger: 'scheduled', passId: PASS } as const;
  const [collection] = await db
    .insert(taskRuns)
    .values({
      ...ran,
      taskKey: 'news-collection',
      dueAt: new Date(nov(25, 3)),
      startedAt: new Date(nov(25, 3)),
      finishedAt: new Date(nov(25, 3, 1)),
      result: 'succeeded',
    })
    .returning();
  await db.insert(taskRuns).values({
    ...ran,
    taskKey: 'detection',
    dueAt: new Date(nov(25, 3, 1)),
    startedAt: new Date(nov(25, 3, 1)),
    progressAt: new Date(nov(25, 3, 2)),
    parentRunId: collection?.id,
    cursor: 'd',
  });
  /** Runs a pass at each of `instants`, in order. */
  const passAt = async (instants: readonly number[]) => {
    for (const at of instants) {
      clock.advance(at - clock.now());
      await api.execute(db, registry);
    }
  };
  return { db, api, registry, passAt, detectionCalls };
}

/**
 * The runs, each as its task, trigger, occurrence, start, end, result, parent and cursor; the
 * postponements and misses journaled; and whether the last run shares its parent's pass.
 */
async function seen(db: Database) {
  const runs = await db.select().from(taskRuns).orderBy(asc(taskRuns.id));
  const entries = await db.select().from(journalEntries).orderBy(asc(journalEntries.id));
  const last = runs.at(-1);
  const parent = runs.find((run) => run.id === last?.parentRunId);
  return {
    runs: runs.map((run) => [
      run.taskKey,
      run.trigger,
      hm(run.dueAt),
      hm(run.startedAt),
      hm(run.finishedAt),
      run.result,
      run.parentRunId,
      run.cursor,
    ]),
    entries: entries.flatMap(({ messageKey, occurredAt, taskRunId }) =>
      /^task_run_(?:postponed|missed)$/u.test(messageKey)
        ? [[messageKey, hm(occurredAt), taskRunId]]
        : [],
    ),
    sharesItsParentsPass: parent !== undefined && last?.passId === parent.passId,
  };
}

/**
 * The two statistics tasks at 05:00 in Paris, 04:00 UTC, which never ran, then the calendar
 * derivation, chained after `parents` of them and due at the instant that its owner computes,
 * `computedIn` after its turn, or never (module map §4), each chunk a minute, on a database of
 * their own: passes at 03:00 and 03:10 UTC on Wednesday 25 November. Gives the derivation's
 * runs, as `seen` does, and whether the last of them shares its parent's pass.
 */
async function deriveAfter(parents: readonly TaskKey[], computedIn: number | null = null) {
  const database = await createTestDatabase();
  onTestFinished(database.close);
  const { execute } = await load();
  const clock = fixedClock(nov(25, 3));
  onTestFinished(installFakeClock(clock));
  const run: ScheduledTask['run'] = async () => {
    await Promise.resolve();
    clock.advance(MINUTE);
    return { kind: 'done', result: 'succeeded' };
  };
  const computed: ScheduledTask['schedules'][number] = {
    kind: 'computed',
    nextDueAt: async () => {
      await Promise.resolve();
      return computedIn === null ? null : toEpochMs(clock.now() + computedIn);
    },
  };
  const daily: ScheduledTask['schedules'] = [{ kind: 'daily', times: () => ['05:00'] }];
  const registry: ScheduledTask[] = [
    { key: 'statistics-update', schedules: daily, run },
    { key: 'statistics-fetch', schedules: daily, run },
    // The computed schedule comes first, so that the run follows the parent of the chained one
    // wherever it is in the list.
    { key: 'calendar-derivation', schedules: [computed, { kind: 'chained', after: parents }], run },
  ];
  await execute(database.db, registry);
  clock.advance(nov(25, 3, 10) - clock.now());
  await execute(database.db, registry);
  const { runs, sharesItsParentsPass } = await seen(database.db);
  return { runs: runs.filter(([key]) => key === 'calendar-derivation'), sharesItsParentsPass };
}

/**
 * A pass of the chained property: the minutes before it, whether the owner asks for a
 * collection just before it, and what the chunks of each task do in it: last a millisecond and
 * succeed or fail, or stop the function at once; for detection, also write a cursor and spend
 * the pass's budget, or write a cursor and then stop the function, a cut (TRV-30).
 */
type Beat = Readonly<{
  minutes: number;
  isAsked: boolean;
  collection: 'succeeds' | 'fails' | 'stops';
  detection: 'succeeds' | 'fails' | 'long' | 'cut' | 'stops';
}>;

// The sequences that one run of the chained property tries.
const CHAINED_SEQUENCES = 30;
// The collection every twenty minutes from 04:00 to 04:40 in Paris, 03:00 to 03:40 UTC.
const EVERY_TWENTY_MINUTES = ['04:00', '04:20', '04:40'];
const RESULTS = { succeeds: 'succeeded', fails: 'failed' } as const;
// What a chunk that writes a cursor adds to its millisecond: the pass's budget and a minute
// for a long one, nothing for the first chunk of a cut.
const SPENT = { long: PASS_BUDGET_MS + MINUTE, cut: 0 } as const;
// Up to six passes from 02:50 UTC, one to fifteen minutes apart, each over within five
// minutes: the last ends before the margin of two hours after the first occurrence, so that
// none is missed. A pass ten minutes or more after one whose function stopped takes over its
// lease, works on the run that the stopped one left running, or closes it as interrupted and
// resumes it once ten minutes passed since its start or its cursor.
const anyChainedBeats = fc.array(
  fc.record({
    minutes: fc.integer({ min: 1, max: 15 }),
    isAsked: fc.boolean(),
    collection: fc.constantFrom('succeeds', 'succeeds', 'fails', 'stops'),
    detection: fc.constantFrom('succeeds', 'succeeds', 'fails', 'long', 'cut', 'stops'),
  }),
  { minLength: 1, maxLength: 6 },
);

/**
 * What the handlers of a chained play share: its clock, and its pass's beat, the runs whose
 * cursor it wrote, the runs that a chunk of it left without an end, and its stop.
 */
type Stage = {
  readonly clock: FixedClock;
  beat: Pick<Beat, 'collection' | 'detection'>;
  readonly wrote: Set<number>;
  readonly unended: Set<number>;
  stop: (value: 'stopped') => void;
};

const startOf = (run: RunRow | undefined) => run?.startedAt?.getTime() ?? Infinity;
const endOf = (run: RunRow | undefined) => run?.finishedAt?.getTime() ?? Infinity;
const isSuccess = (run: RunRow) => run.result === 'succeeded';

/** The handler of `key` on `stage`: its chunks do what the pass's beat says (TRV-30). */
function chunkOf(stage: Stage, key: 'collection' | 'detection'): ScheduledTask['run'] {
  return async ({ runId }) => {
    await Promise.resolve();
    // A chunk takes a millisecond: a run never starts and ends at one instant.
    stage.clock.advance(1);
    const chunk = stage.beat[key];
    if (chunk === 'succeeds' || chunk === 'fails') {
      return { kind: 'done', result: RESULTS[chunk] };
    }
    stage.unended.add(runId);
    if (chunk === 'stops' || (chunk === 'cut' && stage.wrote.has(runId))) {
      stage.stop('stopped');
      // The function stops: this call never returns, and its pass never ends.
      return new Promise<never>(() => undefined);
    }
    stage.wrote.add(runId);
    stage.clock.advance(SPENT[chunk]);
    return { kind: 'more', cursor: String(runId) };
  };
}

/**
 * Empties the scheduler's tables, then records the collection due at 03:40 UTC on the 24th and
 * detection's run for its success.
 */
async function resetChained(db: Database): Promise<void> {
  const tables = sql.raw('task_runs, journal_entries, incidents, outbox_facts, scheduler_lease');
  await db.execute(sql`truncate ${tables} restart identity cascade`);
  const ran = { trigger: 'scheduled', result: 'succeeded', passId: PASS } as const;
  const [collection] = await db
    .insert(taskRuns)
    .values({
      ...ran,
      taskKey: 'news-collection',
      dueAt: new Date(nov(24, 3, 40)),
      startedAt: new Date(nov(24, 3, 40)),
      finishedAt: new Date(nov(24, 3, 41)),
    })
    .returning();
  await db.insert(taskRuns).values({
    ...ran,
    taskKey: 'detection',
    dueAt: new Date(nov(24, 3, 41)),
    startedAt: new Date(nov(24, 3, 41)),
    finishedAt: new Date(nov(24, 3, 42)),
    parentRunId: collection?.id,
  });
}

/**
 * Plays `beats` from 02:50 UTC on the 25th: before each pass the clock moves, and the owner
 * may ask for a collection, which a pass runs before detection. Gives the instants of the
 * passes that ran, under the lease, and the ends of the whole ones, whose chunks all ended
 * their runs.
 */
async function playChained(
  db: Database,
  api: Awaited<ReturnType<typeof load>>,
  beats: readonly Beat[],
) {
  const clock = fixedClock(nov(25, 2, 50));
  const restore = installFakeClock(clock);
  const beat = { collection: 'succeeds', detection: 'succeeds' } as const;
  const stage: Stage = { clock, beat, wrote: new Set(), unended: new Set(), stop: () => undefined };
  const registry: ScheduledTask[] = [
    {
      key: 'news-collection',
      schedules: [{ kind: 'daily', times: () => EVERY_TWENTY_MINUTES }],
      run: chunkOf(stage, 'collection'),
    },
    {
      key: 'detection',
      schedules: [{ kind: 'chained', after: ['news-collection'] }],
      run: chunkOf(stage, 'detection'),
    },
  ];
  const passes: number[] = [];
  const wholeEnds: number[] = [];
  try {
    for (const one of beats) {
      clock.advance(one.minutes * MINUTE);
      const stopped = Promise.withResolvers<'stopped'>();
      stage.beat = one;
      stage.wrote.clear();
      stage.unended.clear();
      stage.stop = stopped.resolve;
      await (one.isAsked ? api.requestRun(db, registry, 'news-collection') : Promise.resolve());
      const at = clock.now();
      const outcome = await Promise.race([api.execute(db, registry), stopped.promise]);
      const hasRun = outcome === 'stopped' || outcome.ok;
      passes.push(...(hasRun ? [at] : []));
      wholeEnds.push(...(hasRun && stage.unended.size === 0 ? [clock.now()] : []));
    }
  } finally {
    restore();
  }
  return { passes, wholeEnds };
}

/**
 * What the runs and the journal hold wrong once a chained play ended (TRV-26, TRV-28, TRV-30,
 * CL-TRV-07, CL-TRV-08): the end of a whole pass at which no run of detection that had started
 * stands for the latest success of the collection, each success being an occurrence due at its
 * end; an occurrence with two runs of detection, besides a cut one and its resumptions; a run
 * of detection due at another instant than its parent's end, a success; and an occurrence of
 * detection journaled as postponed twice, or that is no success, or whose entry's run stands
 * for it, had not started by the first pass from it, or had ended when it came.
 */
async function chainedFaultsOf(db: Database, played: Awaited<ReturnType<typeof playChained>>) {
  const runs = await db.select().from(taskRuns);
  const postponed = await db
    .select({ runId: journalEntries.taskRunId, at: journalEntries.occurredAt })
    .from(journalEntries)
    .where(
      and(
        eq(journalEntries.messageKey, 'task_run_postponed'),
        sql`${journalEntries.messageParams}->>'task' = 'detection'`,
      ),
    );
  const ends = runs
    .filter((run) => run.taskKey === 'news-collection' && isSuccess(run))
    .map((run) => endOf(run));
  const detections = runs.filter((run) => run.taskKey === 'detection');
  const isStoodForAt = (at: number) => {
    const latest = Math.max(...ends.filter((end) => end <= at));
    return detections.some((run) => run.dueAt.getTime() >= latest && startOf(run) <= at);
  };
  const dues = detections
    .filter((run) => run.result !== 'interrupted')
    .map((run) => run.dueAt.getTime());
  const parentEndOf = (run: RunRow) =>
    endOf(runs.find((one) => one.id === run.parentRunId && isSuccess(one)));
  const firstPassFrom = (at: number) => Math.min(...played.passes.filter((pass) => pass >= at));
  const isTrue = ({ runId, at }: (typeof postponed)[number]) => {
    const holder = detections.find((run) => run.id === runId);
    const due = at.getTime();
    const isHeld = startOf(holder) <= firstPassFrom(due) && endOf(holder) > due;
    return ends.includes(due) && (holder?.dueAt.getTime() ?? due) < due && isHeld;
  };
  const journaled = postponed.map(({ at }) => at.getTime());
  return {
    late: played.wholeEnds.filter((at) => !isStoodForAt(at)),
    twice: dues.filter((due, index) => dues.indexOf(due) !== index),
    unparented: detections
      .filter((run) => parentEndOf(run) !== run.dueAt.getTime())
      .map((run) => run.id),
    untrue: postponed.filter((entry) => !isTrue(entry)).map(({ at }) => at.getTime()),
    journaledTwice: journaled.filter((due, index) => journaled.indexOf(due) !== index),
  };
}

describe('when a task comes due', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[TRV-26] runs a chained task once for a success of its parent, though it started in the millisecond its parent ended', async () => {
    const database = await createTestDatabase();
    onTestFinished(database.close);
    const { db } = database;
    const { execute } = await load();
    const clock = fixedClock(AT);
    onTestFinished(installFakeClock(clock));
    const calls: string[] = [];
    let isDue = true;
    // The statistics fetch, due at 10:00 UTC until it has run, and the calendar derivation,
    // chained to it. Neither handler takes any time, as a quick one may on the real clock.
    const statisticsFetch: ScheduledTask = {
      key: 'statistics-fetch',
      schedules: [
        {
          kind: 'computed',
          nextDueAt: async () => {
            await Promise.resolve();
            return isDue ? AT : null;
          },
        },
      ],
      run: async () => {
        await Promise.resolve();
        isDue = false;
        calls.push('statistics-fetch');
        return { kind: 'done', result: 'succeeded' };
      },
    };
    const derivation: ScheduledTask = {
      key: 'calendar-derivation',
      schedules: [{ kind: 'chained', after: ['statistics-fetch'] }],
      run: async () => {
        await Promise.resolve();
        calls.push('calendar-derivation');
        return { kind: 'done', result: 'succeeded' };
      },
    };
    const registry = [statisticsFetch, derivation];
    await execute(db, registry);
    // The next pass finds no new success of the parent: it ended when the derivation started.
    clock.advance(5 * MINUTE);
    await execute(db, registry);
    const runs = await db.select().from(taskRuns).orderBy(asc(taskRuns.id));
    expect({
      calls,
      runs: runs.map(({ taskKey, startedAt, finishedAt }) => ({
        taskKey,
        startedAt: startedAt?.getTime(),
        finishedAt: finishedAt?.getTime(),
      })),
    }).toStrictEqual({
      calls: ['statistics-fetch', 'calendar-derivation'],
      runs: [
        { taskKey: 'statistics-fetch', startedAt: AT, finishedAt: AT },
        { taskKey: 'calendar-derivation', startedAt: AT, finishedAt: AT },
      ],
    });
  });

  it('[CL-TRV-08] gives no occurrence to a computed schedule that throws, logs it, runs the later tasks and writes the plan', async () => {
    const database = await createTestDatabase();
    onTestFinished(database.close);
    const { db } = database;
    const { execute, wakePlan } = await load();
    const clock = fixedClock(AT);
    onTestFinished(installFakeClock(clock));
    const lines: string[] = [];
    const errors = vi.spyOn(console, 'error').mockImplementation((line: unknown) => {
      lines.push(String(line));
    });
    onTestFinished(() => {
      errors.mockRestore();
    });
    // The link check ran yesterday, so that the run checks read its schedule as well.
    await db.insert(taskRuns).values({
      taskKey: 'link-check',
      trigger: 'scheduled',
      dueAt: new Date(nov(23, 10)),
      startedAt: new Date(nov(23, 10)),
      finishedAt: new Date(nov(23, 10, 1)),
      result: 'succeeded',
      passId: PASS,
    });
    const broken: ScheduledTask = {
      key: 'link-check',
      schedules: [
        {
          kind: 'computed',
          nextDueAt: async () => {
            await Promise.resolve();
            throw new Error('A bug in the owner of the schedule.');
          },
        },
      ],
      run: async () => {
        await Promise.resolve();
        return { kind: 'done', result: 'succeeded' };
      },
    };
    // The purge at 10:30 in Paris, 09:30 UTC, which never ran: due at once.
    const purge: ScheduledTask = {
      key: 'purge',
      schedules: [{ kind: 'daily', times: () => ['10:30'] }],
      run: async () => {
        await Promise.resolve();
        return { kind: 'done', result: 'succeeded' };
      },
    };
    await execute(db, [broken, purge]);
    const runs = await db.select().from(taskRuns).orderBy(asc(taskRuns.id));
    const line = {
      level: 'error',
      message: 'A computed schedule threw: its task has no occurrence from it for now.',
      context: { task: 'link-check', error: 'Error' },
    };
    // The run checks at the start and the end of the pass, the task's turn, and the plan.
    expect({
      log: lines.map((one): unknown => JSON.parse(one)),
      runs: runs.map(({ taskKey, startedAt, result }) => ({
        taskKey,
        startedAt: startedAt?.getTime(),
        result,
      })),
      lease: await db.select().from(schedulerLease),
    }).toStrictEqual({
      log: [line, line, line, line],
      runs: [
        { taskKey: 'link-check', startedAt: nov(23, 10), result: 'succeeded' },
        { taskKey: 'purge', startedAt: AT, result: 'succeeded' },
      ],
      lease: [{ id: 1, passId: null, expiresAt: null }],
    });
    expect(await wakePlan.readPlan(clock.now())).toMatchObject({
      ok: true,
      plan: { entries: [{ task: 'purge', dueAt: nov(25, 9, 30) }] },
    });
  });

  it('[TRV-26] [TRV-28] [TRV-30] [CL-TRV-07] [CL-TRV-08] runs a chained task for a success of its parent that ended before the resumption of its cut run started, once that resumption ends', async () => {
    // The collection is also due at 04:20 in Paris, 03:20 UTC: the pass then closes
    // detection's cut run, runs the collection, resumes detection, then runs it for the
    // collection's success, in the collection's pass.
    const { db, passAt, detectionCalls } = await cutDetection(['04:00', '04:20']);
    await passAt([nov(25, 3, 20), nov(25, 3, 30), nov(25, 5, 30)]);
    expect(await seen(db)).toStrictEqual({
      runs: [
        ['news-collection', 'scheduled', '03:00', '03:00', '03:01', 'succeeded', null, null],
        ['detection', 'scheduled', '03:01', '03:01', '03:20', 'interrupted', 1, 'd'],
        ['news-collection', 'scheduled', '03:20', '03:20', '03:21', 'succeeded', null, null],
        ['detection', 'scheduled', '03:01', '03:21', '03:22', 'succeeded', 1, 'd'],
        ['detection', 'scheduled', '03:21', '03:22', '03:23', 'succeeded', 3, null],
      ],
      entries: [['task_run_postponed', '03:21', 4]],
      sharesItsParentsPass: true,
    });
    expect(detectionCalls).toStrictEqual([
      { run: 4, cursor: 'd' },
      { run: 5, cursor: null },
    ]);
  });

  it('[TRV-26] [TRV-28] [TRV-30] [TRV-33] [CL-TRV-07] [CL-TRV-08] runs a chained task for an on-demand success of its parent that the pass ran before it resumed its cut run', async () => {
    // The owner asks for the collection at 03:12 UTC; the pass of 03:15 runs it first.
    const { db, api, registry, passAt, detectionCalls } = await cutDetection(['04:00']);
    await api.requestRun(db, registry, 'news-collection');
    await passAt([nov(25, 3, 15), nov(25, 3, 20), nov(25, 3, 25), nov(25, 5, 30)]);
    expect(await seen(db)).toStrictEqual({
      runs: [
        ['news-collection', 'scheduled', '03:00', '03:00', '03:01', 'succeeded', null, null],
        ['detection', 'scheduled', '03:01', '03:01', '03:15', 'interrupted', 1, 'd'],
        ['news-collection', 'on_demand', '03:12', '03:15', '03:16', 'succeeded', null, null],
        ['detection', 'scheduled', '03:01', '03:16', '03:17', 'succeeded', 1, 'd'],
        ['detection', 'scheduled', '03:16', '03:17', '03:18', 'succeeded', 3, null],
      ],
      entries: [['task_run_postponed', '03:16', 4]],
      sharesItsParentsPass: true,
    });
    expect(detectionCalls).toStrictEqual([
      { run: 4, cursor: 'd' },
      { run: 5, cursor: null },
    ]);
  });

  it('[TRV-26] [CL-TRV-08] runs a task chained after two parents once when both succeed in one pass, due at the later success, which stands for the earlier', async () => {
    // The statistics update runs from 03:00 to 03:01 and the statistics fetch from 03:01 to
    // 03:02; the derivation then stands for both successes, and the pass of 03:10 finds none new.
    expect(await deriveAfter(['statistics-update', 'statistics-fetch'])).toStrictEqual({
      runs: [['calendar-derivation', 'scheduled', '03:02', '03:02', '03:03', 'succeeded', 2, null]],
      sharesItsParentsPass: true,
    });
  });

  it("[TRV-26] [CL-TRV-08] runs a task chained after a parent in its parent's pass, due at that parent's success, though the instant that its owner computes is still to come", async () => {
    // The owner of the derivation computes an instant half an hour after each of its turns.
    expect(await deriveAfter(['statistics-update'], 30 * MINUTE)).toStrictEqual({
      runs: [['calendar-derivation', 'scheduled', '03:01', '03:02', '03:03', 'succeeded', 1, null]],
      sharesItsParentsPass: true,
    });
  });

  it('[TRV-26] [TRV-28] [TRV-30] [CL-TRV-07] [CL-TRV-08] runs a chained task once for the latest success of its parent by the end of every pass whose chunks all end, and journals as postponed only an occurrence that waited for another of its runs, through random passes, requests, failures, long chunks, cuts, functions that stop and resumptions', async () => {
    const database = await createTestDatabase();
    onTestFinished(database.close);
    const { db } = database;
    const api = await load();
    const property = fc.asyncProperty(anyChainedBeats, async (beats) => {
      await resetChained(db);
      const played = await playChained(db, api, beats);
      expect(await chainedFaultsOf(db, played)).toStrictEqual({
        late: [],
        twice: [],
        unparented: [],
        untrue: [],
        journaledTwice: [],
      });
    });
    await expect(fc.assert(property, { numRuns: CHAINED_SEQUENCES })).resolves.toBeUndefined();
  });
});
