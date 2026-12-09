import { asc } from 'drizzle-orm';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase, journalEntries, taskRuns } from '@/lib/db';
import { DATABASE_TEST_TIMEOUT_MS } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { PASS_BUDGET_MS } from './limits';

import type { ScheduledTask, TaskContext } from './types';
import type { TaskKey } from '@/lib/wake-plan';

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

describe("a task's turn", { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[TRV-28] [TRV-33] [CL-TRV-07] journals the occurrences that an on-demand run holds back, though passes an hour apart find it stale, close it and resume it, each resumption due at its request', async () => {
    const database = await createTestDatabase();
    onTestFinished(database.close);
    const { db } = database;
    const { execute, requestRun } = await load();
    const clock = fixedClock(nov(23, 3));
    onTestFinished(installFakeClock(clock));
    const moveTo = (instant: number) => clock.advance(instant - clock.now());
    let isBusy = false;
    // The purge at 04:00 in Paris, 03:00 UTC, whose chunks spend the pass's budget while it
    // is busy.
    const purge: ScheduledTask = {
      key: 'purge',
      schedules: [{ kind: 'daily', times: () => ['04:00'] }],
      run: async ({ cursor }) => {
        await Promise.resolve();
        clock.advance(isBusy ? PASS_BUDGET_MS + MINUTE : MINUTE);
        return isBusy
          ? { kind: 'more', cursor: `${cursor ?? ''}a` }
          : { kind: 'done', result: 'succeeded' };
      },
    };
    await execute(db, [purge]);
    // On the 24th the owner asks at 03:01, after the occurrence of 03:00, and the on-demand
    // run spends the budget of each pass. The passes then come at ten past each hour, as in
    // the hourly fallback of a failing cache: each one finds the run stale, closes it as
    // interrupted and resumes it, the last one on the 25th, after that day's occurrence came.
    moveTo(utc(3, 1));
    isBusy = true;
    await requestRun(db, [purge], 'purge');
    await execute(db, [purge]);
    const hourly = Array.from({ length: 24 }, (_, index) => utc(4 + index, 10));
    for (const instant of hourly) {
      moveTo(instant);
      isBusy = instant < nov(25, 3);
      await execute(db, [purge]);
    }
    const runs = await db.select().from(taskRuns).orderBy(asc(taskRuns.id));
    const entries = await db.select().from(journalEntries).orderBy(asc(journalEntries.id));
    const onDemand = runs.filter(({ trigger }) => trigger === 'on_demand');
    const ofKey = (key: string) => entries.filter(({ messageKey }) => messageKey === key);
    const others = entries.filter(
      ({ messageKey }) =>
        messageKey !== 'task_run_interrupted' && messageKey !== 'task_run_postponed',
    );
    expect({
      scheduled: runs
        .filter(({ trigger }) => trigger === 'scheduled')
        .map(({ dueAt, startedAt, result }) => ({
          dueAt: dueAt.getTime(),
          startedAt: startedAt?.getTime(),
          result,
        })),
      onDemand: {
        dues: [...new Set(onDemand.map(({ dueAt }) => dueAt.getTime()))],
        starts: onDemand.map(({ startedAt }) => startedAt?.getTime()),
        results: onDemand.map(({ result }) => result),
      },
      postponed: ofKey('task_run_postponed').map(({ taskRunId, occurredAt }) => ({
        taskRunId,
        at: occurredAt.getTime(),
      })),
      interrupted: ofKey('task_run_interrupted').map(({ taskRunId }) => taskRunId),
      others: others.map(({ messageKey, occurredAt }) => ({
        messageKey,
        at: occurredAt.getTime(),
      })),
    }).toStrictEqual({
      scheduled: [
        { dueAt: nov(23, 3), startedAt: nov(23, 3), result: 'succeeded' },
        // The run of the 25th stands for both occurrences; the on-demand success stood for the
        // catch-up run of the 24th.
        { dueAt: nov(25, 3), startedAt: nov(25, 3, 11), result: 'succeeded' },
      ],
      // Every resumption keeps the request instant as its due instant, though the catch-up run
      // of the 24th is due at the occurrence of the 25th when the last one starts.
      onDemand: {
        dues: [utc(3, 1)],
        starts: [utc(3, 1), ...hourly],
        results: [...Array.from({ length: 24 }, () => 'interrupted'), 'succeeded'],
      },
      // The occurrence of the 24th, held back from the request on, and that of the 25th, which
      // came while the run was stale, before the pass that resumed it.
      postponed: [
        { taskRunId: onDemand[0]?.id, at: utc(3) },
        { taskRunId: onDemand.at(-1)?.id, at: nov(25, 3) },
      ],
      interrupted: onDemand.slice(0, -1).map(({ id }) => id),
      others: [
        { messageKey: 'task_run_succeeded', at: nov(23, 3, 1) },
        { messageKey: 'task_run_missed', at: utc(5, 10) },
        { messageKey: 'incident_opened', at: utc(5, 10) },
        { messageKey: 'task_run_succeeded', at: nov(25, 3, 11) },
        { messageKey: 'incident_closed', at: nov(25, 3, 11) },
        { messageKey: 'task_run_succeeded', at: nov(25, 3, 12) },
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

  it('[CL-TRV-08] starts one scheduled run of a task a pass, though its owner keeps it due and the budget is not spent', async () => {
    const database = await createTestDatabase();
    onTestFinished(database.close);
    const { db } = database;
    const { execute } = await load();
    const clock = fixedClock(utc(10));
    onTestFinished(installFakeClock(clock));
    let calls = 0;
    // A link check that its owner keeps due at 10:00 UTC, whose chunk takes no time. Should a
    // pass start it again and again, its third call spends the budget, which ends the pass.
    const check: ScheduledTask = {
      key: 'link-check',
      schedules: [
        {
          kind: 'computed',
          nextDueAt: async () => {
            await Promise.resolve();
            return utc(10);
          },
        },
      ],
      run: async () => {
        await Promise.resolve();
        calls += 1;
        clock.advance(calls < 3 ? 0 : PASS_BUDGET_MS);
        return { kind: 'done', result: 'succeeded' };
      },
    };
    await execute(db, [check]);
    const runs = await db.select().from(taskRuns);
    expect({ calls, starts: runs.map(({ startedAt }) => startedAt?.getTime()) }).toStrictEqual({
      calls: 1,
      starts: [utc(10)],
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

  it('[TRV-28] [TRV-31] [CL-TRV-07] [CL-TRV-08] journals for a catch-up run only the latest occurrence that came, or was missed, before the run it waited for ended', async () => {
    const database = await createTestDatabase();
    onTestFinished(database.close);
    const { db } = database;
    const { execute } = await load();
    const clock = fixedClock(nov(25, 5, 25));
    onTestFinished(installFakeClock(clock));
    // Five tasks at 04:00 and 06:20 in Paris, 03:00 and 05:20 UTC, whose occurrence of 03:00
    // is missed at 05:00 and whose catch-up run, at the pass of 05:25, stands for 05:20 too.
    // The purge's run of 03:00 failed at 05:10, ten minutes before 05:20 came; the backup's
    // at 05:22; the link check's at 03:01, and the owner's run, from 04:00, at 05:10; the news
    // collection's at 05:20, the very millisecond 05:20 came; the recalculation's at 03:01, and
    // the owner's run, from 04:00, at 05:22, after 03:00 was missed and after 05:20 came.
    const ended = (taskKey: TaskKey, trigger: 'scheduled' | 'on_demand', at: number) => {
      const startedAt = new Date(nov(25, trigger === 'scheduled' ? 3 : 4));
      return {
        taskKey,
        trigger,
        dueAt: startedAt,
        startedAt,
        finishedAt: new Date(at),
        result: 'failed' as const,
        passId: PASS,
      };
    };
    await db
      .insert(taskRuns)
      .values([
        ended('purge', 'scheduled', nov(25, 5, 10)),
        ended('backup', 'scheduled', nov(25, 5, 22)),
        ended('link-check', 'scheduled', nov(25, 3, 1)),
        ended('link-check', 'on_demand', nov(25, 5, 10)),
        ended('news-collection', 'scheduled', nov(25, 5, 20)),
        ended('recalculation', 'scheduled', nov(25, 3, 1)),
        ended('recalculation', 'on_demand', nov(25, 5, 22)),
      ]);
    const keys = ['purge', 'backup', 'link-check', 'news-collection', 'recalculation'] as const;
    await execute(
      db,
      keys.map((key): ScheduledTask => ({
        key,
        schedules: [{ kind: 'daily', times: () => ['04:00', '06:20'] }],
        run: async () => {
          await Promise.resolve();
          return { kind: 'done', result: 'succeeded' };
        },
      })),
    );
    const runs = await db.select().from(taskRuns).orderBy(asc(taskRuns.id));
    const entries = await db.select().from(journalEntries).orderBy(asc(journalEntries.id));
    expect({
      catchUps: runs.slice(7).map(({ taskKey, dueAt, startedAt }) => [taskKey, dueAt, startedAt]),
      missed: entries.filter((entry) => entry.messageKey === 'task_run_missed').length,
      postponed: entries.flatMap(({ messageKey, messageParams, occurredAt, taskRunId }) =>
        messageKey === 'task_run_postponed' ? [[messageParams, occurredAt, taskRunId]] : [],
      ),
    }).toStrictEqual({
      catchUps: keys.map((key) => [key, new Date(nov(25, 5, 20)), new Date(nov(25, 5, 25))]),
      missed: 5,
      // The backup's 05:20 came while its run ran; the link check's catch-up run waited for
      // the owner's run from 05:00; the purge's own run of 03:00 stood for that occurrence, as
      // the news collection's did, and 05:20 came once each had ended, the news collection's in
      // that very millisecond; the recalculation's catch-up run waited for the owner's run from
      // 05:00, and 05:20 came during that run: only 05:20, the later, is journaled.
      postponed: [
        [{ task: 'backup' }, new Date(nov(25, 5, 20)), runs[1]?.id],
        [{ task: 'link-check' }, new Date(nov(25, 3)), runs[3]?.id],
        [{ task: 'recalculation' }, new Date(nov(25, 5, 20)), runs[6]?.id],
      ],
    });
  });

  it.each([
    { run: 'its scheduled run of 03:00', trigger: 'scheduled', heldFirst: [] },
    { run: "its owner's run, before any scheduled one", trigger: 'on_demand', heldFirst: [utc(3)] },
  ] as const)(
    '[TRV-28] [CL-TRV-07] [CL-TRV-08] journals the occurrence that came while the last chunk of the run before ran, though the scheduled run starts only after a later occurrence: $run',
    async ({ trigger, heldFirst }) => {
      const database = await createTestDatabase();
      onTestFinished(database.close);
      const { db } = database;
      const { execute } = await load();
      const clock = fixedClock(utc(3, 17));
      onTestFinished(installFakeClock(clock));
      // The purge at 04:00, 04:20 and 04:40 in Paris, 03:00, 03:20 and 03:40 UTC. Its run due at
      // 03:00, the scheduled one or one that its owner asked then, wrote its cursor at 03:16; the
      // pass of 03:17 gives it its last chunk, which ends it at 03:21 with the pass's budget, a
      // minute after 03:20 came. The next pass comes at 03:45 and starts the run due at 03:40,
      // which stands for 03:20 too. A task that never ran on schedule is due at its latest
      // occurrence (CL-TRV-08), which the owner's run holds back from the pass of 03:17: 03:00.
      let chunkMs = PASS_BUDGET_MS;
      const purge: ScheduledTask = {
        key: 'purge',
        schedules: [{ kind: 'daily', times: () => ['04:00', '04:20', '04:40'] }],
        run: async () => {
          await Promise.resolve();
          clock.advance(chunkMs);
          return { kind: 'done', result: 'succeeded' };
        },
      };
      await db.insert(taskRuns).values({
        taskKey: 'purge',
        trigger,
        dueAt: new Date(utc(3)),
        startedAt: new Date(utc(3)),
        progressAt: new Date(utc(3, 16)),
        cursor: 'a',
        passId: PASS,
      });
      await execute(db, [purge]);
      chunkMs = MINUTE;
      clock.advance(utc(3, 45) - clock.now());
      await execute(db, [purge]);
      const runs = await db.select().from(taskRuns).orderBy(asc(taskRuns.id));
      const entries = await db.select().from(journalEntries).orderBy(asc(journalEntries.id));
      expect({
        runs: runs.map((run) => [run.dueAt, run.startedAt, run.finishedAt, run.result]),
        postponed: entries.flatMap(({ messageKey, occurredAt, taskRunId }) =>
          messageKey === 'task_run_postponed' ? [[occurredAt, taskRunId]] : [],
        ),
      }).toStrictEqual({
        runs: [
          [new Date(utc(3)), new Date(utc(3)), new Date(utc(3, 21)), 'succeeded'],
          [new Date(utc(3, 40)), new Date(utc(3, 45)), new Date(utc(3, 46)), 'succeeded'],
        ],
        postponed: [...heldFirst, utc(3, 20)].map((at) => [new Date(at), runs[0]?.id]),
      });
    },
  );

  it('[TRV-26] [CL-TRV-08] runs a task once when its chained and its computed occurrences have both come, due at the later one, which stands for the earlier', async () => {
    const database = await createTestDatabase();
    onTestFinished(database.close);
    const { db } = database;
    const { execute } = await load();
    const at = utc(10);
    const clock = fixedClock(at);
    onTestFinished(installFakeClock(clock));
    // The statistics update, due at 10:00 UTC until it has run, a minute long; game tracking,
    // chained to it and due at 09:55, an expected availability, until it has run.
    const dueAtOf = { 'statistics-update': at, 'game-tracking': toEpochMs(at - 5 * MINUTE) };
    const ran = new Set<TaskKey>();
    const task = (key: keyof typeof dueAtOf, schedules: ScheduledTask['schedules']) => ({
      key,
      schedules: [
        ...schedules,
        {
          kind: 'computed' as const,
          nextDueAt: async () => {
            await Promise.resolve();
            return ran.has(key) ? null : dueAtOf[key];
          },
        },
      ],
      run: async () => {
        await Promise.resolve();
        ran.add(key);
        clock.advance(MINUTE);
        return { kind: 'done' as const, result: 'succeeded' as const };
      },
    });
    const registry = [
      task('statistics-update', []),
      task('game-tracking', [{ kind: 'chained', after: ['statistics-update'] }]),
    ];
    await execute(db, registry);
    clock.advance(5 * MINUTE);
    await execute(db, registry);
    const runs = await db.select().from(taskRuns).orderBy(asc(taskRuns.id));
    expect(
      runs.map(({ taskKey, dueAt, startedAt, parentRunId }) => [
        taskKey,
        dueAt.getTime(),
        startedAt?.getTime(),
        parentRunId,
      ]),
    ).toStrictEqual([
      ['statistics-update', at, at, null],
      ['game-tracking', at + MINUTE, at + MINUTE, runs[0]?.id],
    ]);
  });
});
