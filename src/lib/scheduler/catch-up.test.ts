import { asc } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase, incidents, journalEntries, schedulerLease, taskRuns } from '@/lib/db';
import { getParams } from '@/lib/params';
import { DATABASE_TEST_TIMEOUT_MS } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { catchUpOf, pendingMissOf } from './catch-up';
import { loadStates } from './runs';

import type { CatchUpFacts } from './catch-up';
import type { ScheduledTask } from './types';
import type { Database } from '@/lib/db';
import type { EpochMs } from '@/lib/time';
import type { TaskKey } from '@/lib/wake-plan';

const PROCESS_FAKE = Symbol.for('egoscope.runtime-cache.process-fake');
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** An instant of November 2026 in UTC, by its day, its hour and its minute. */
const nov = (day: number, hour: number, minute = 0) =>
  toEpochMs(Date.UTC(2026, 10, day, hour, minute));
const PASS = '00000000-0000-4000-8000-000000000002';

/** The scheduler as a deployment loads it, over the process's fake cache. */
async function load() {
  vi.resetModules();
  vi.stubEnv('EGOSCOPE_FAKES', 'runtime-cache');
  vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_test');
  vi.stubGlobal(PROCESS_FAKE, undefined);
  return import('.');
}

/** A call that answers `value` on a later turn, as a real one does. */
const answer =
  <T>(value: T) =>
  async (): Promise<T> => {
    await Promise.resolve();
    return value;
  };

// The purge at 04:00 in Paris, 03:00 UTC in winter.
const purge: ScheduledTask = {
  key: 'purge',
  schedules: [{ kind: 'daily', times: () => ['04:00'] }],
  run: answer({ kind: 'done', result: 'succeeded' }),
};

// The statistics update at 15:00 in Paris, 14:00 UTC in winter, which waits for the source.
const statisticsUpdate: ScheduledTask = {
  key: 'statistics-update',
  schedules: [{ kind: 'daily', times: () => ['15:00'] }],
  run: answer({ kind: 'done', result: 'succeeded' }),
  readyGuard: {
    probe: 'stats-source-refresh',
    call: answer({ found: true }),
    check: answer({ ready: true }),
    cutoff: (dueAt) => toEpochMs(dueAt + 5 * HOUR),
  },
};

describe('the catch-up run', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    return database.close;
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[TRV-31] [CL-TRV-08] [CL-TRV-23] stays to start until a scheduled run starts once the occurrence is missed, or a run that started at or after it stands for it', async () => {
    const params = await getParams(db);
    // The purge of the 25th, missed at 05:00 UTC, the margin of two hours after it.
    const pending: CatchUpFacts = {
      lastMiss: { dueAt: nov(25, 3), journaledAt: nov(25, 10) },
      lastScheduledStartedAt: nov(25, 3),
      lastSuccessStartedAt: nov(24, 3),
      lastScheduledEndStartedAt: nov(25, 3),
    };
    const cases: readonly CatchUpFacts[] = [
      pending,
      { ...pending, lastMiss: null },
      { ...pending, lastScheduledStartedAt: toEpochMs(nov(25, 5) - 1) },
      { ...pending, lastScheduledStartedAt: nov(25, 5) },
      // Journaled under a margin of one hour, which has grown since.
      { ...pending, lastMiss: { dueAt: nov(25, 3), journaledAt: nov(25, 4) } },
      {
        ...pending,
        lastScheduledStartedAt: nov(25, 4),
        lastMiss: { dueAt: nov(25, 3), journaledAt: nov(25, 4) },
      },
      { ...pending, lastSuccessStartedAt: toEpochMs(nov(25, 3) - 1) },
      { ...pending, lastSuccessStartedAt: nov(25, 3) },
      { ...pending, lastScheduledEndStartedAt: toEpochMs(nov(25, 3) - 1) },
    ];
    const due = nov(25, 3);
    expect({
      purge: cases.map((facts) => pendingMissOf(purge, facts, params)),
      update: cases.map((facts) => pendingMissOf(statisticsUpdate, facts, params)),
    }).toStrictEqual({
      purge: [due, null, due, null, due, null, due, null, due],
      // A scheduled run of the update that started at or after it and ended stood for it.
      update: [null, null, null, null, null, null, null, null, due],
    });
  });

  it('[TRV-28] [CL-TRV-08] is due at the latest occurrence that has come, when later than the last missed one', async () => {
    const params = await getParams(db);
    const facts: CatchUpFacts = {
      lastMiss: { dueAt: nov(24, 3), journaledAt: nov(24, 10) },
      lastScheduledStartedAt: nov(23, 3),
      lastSuccessStartedAt: nov(23, 3),
      lastScheduledEndStartedAt: nov(23, 3),
    };
    const computed: ScheduledTask = {
      ...purge,
      key: 'backup',
      schedules: [{ kind: 'computed', nextDueAt: answer(null) }],
    };
    // Detection, chained to the news collection, which last succeeded at 17:00 UTC on the
    // 24th; the calendar derivation, chained to a statistics fetch that never succeeded.
    const chained = (key: TaskKey, parent: TaskKey): ScheduledTask => ({
      ...purge,
      key,
      schedules: [{ kind: 'chained', after: [parent] }],
    });
    await db.insert(taskRuns).values({
      taskKey: 'news-collection',
      trigger: 'on_demand',
      dueAt: new Date(nov(24, 16, 59)),
      startedAt: new Date(nov(24, 16, 59)),
      finishedAt: new Date(nov(24, 17)),
      result: 'succeeded',
      passId: PASS,
    });
    const stateOf = await loadStates(db);
    const moment = (at: EpochMs) => ({ at, params, timeZone: 'Europe/Paris', stateOf });
    const [justBefore, atIt] = [moment(nov(25, 2, 59)), moment(nov(25, 3))];
    expect([
      catchUpOf(purge, facts, justBefore),
      catchUpOf(purge, facts, atIt),
      catchUpOf(computed, facts, atIt),
      catchUpOf(purge, { ...facts, lastMiss: null }, atIt),
      catchUpOf(chained('detection', 'news-collection'), facts, justBefore),
      catchUpOf(chained('calendar-derivation', 'statistics-fetch'), facts, justBefore),
    ]).toStrictEqual([nov(24, 3), nov(25, 3), nov(24, 3), null, nov(24, 17), nov(24, 3)]);
  });

  it('[TRV-30] [CA-TRV-09] [CL-TRV-07] [CL-TRV-08] resumes from its cursor a cut run whose occurrence the run check finds missed, as its one catch-up run', async () => {
    const { execute } = await load();
    const cursors: (string | null)[] = [];
    const resumable: ScheduledTask = {
      ...purge,
      run: async ({ cursor }) => {
        cursors.push(cursor);
        return answer({ kind: 'done', result: 'succeeded' } as const)();
      },
    };
    const scheduled = { taskKey: 'purge', trigger: 'scheduled', passId: PASS } as const;
    const success = { result: 'succeeded', finishedAt: new Date(nov(24, 3, 1)) } as const;
    await db.insert(taskRuns).values([
      { ...scheduled, ...success, dueAt: new Date(nov(24, 3)), startedAt: new Date(nov(24, 3)) },
      // The run of the 25th wrote its progress mark at 03:04 UTC with its cursor, then its
      // function stopped, leaving the lease, which expires at 03:10; no pass came by 05:00.
      {
        ...scheduled,
        dueAt: new Date(nov(25, 3)),
        startedAt: new Date(nov(25, 3)),
        progressAt: new Date(nov(25, 3, 4)),
        cursor: '3',
      },
    ]);
    await db
      .insert(schedulerLease)
      .values({ id: 1, passId: PASS, expiresAt: new Date(nov(25, 3, 10)) });
    const restore = installFakeClock(fixedClock(nov(25, 5, 5)));
    try {
      await execute(db, [resumable]);
    } finally {
      restore();
    }
    const runs = await db.select().from(taskRuns).orderBy(asc(taskRuns.id));
    const entries = await db.select().from(journalEntries).orderBy(asc(journalEntries.id));
    expect({
      cursors,
      runs: runs.map(({ dueAt, startedAt, progressAt, passId, cursor, result }) => ({
        dueAt,
        startedAt,
        progressAt,
        passId,
        cursor,
        result,
      })),
      journal: entries.map(({ messageKey, messageParams }) => ({ messageKey, messageParams })),
    }).toStrictEqual({
      cursors: ['3'],
      runs: [
        {
          dueAt: new Date(nov(24, 3)),
          startedAt: new Date(nov(24, 3)),
          progressAt: null,
          passId: PASS,
          cursor: null,
          result: 'succeeded',
        },
        {
          dueAt: new Date(nov(25, 3)),
          startedAt: new Date(nov(25, 3)),
          progressAt: new Date(nov(25, 3, 4)),
          passId: PASS,
          cursor: '3',
          result: 'interrupted',
        },
        {
          dueAt: new Date(nov(25, 3)),
          startedAt: new Date(nov(25, 5, 5)),
          progressAt: new Date(nov(25, 5, 5)),
          passId: PASS,
          cursor: '3',
          result: 'succeeded',
        },
      ],
      journal: [
        { messageKey: 'task_run_interrupted', messageParams: { task: 'purge' } },
        { messageKey: 'task_run_missed', messageParams: { task: 'purge', dueAt: nov(25, 3) } },
        { messageKey: 'incident_opened', messageParams: { incident: { kind: 'task_not_run' } } },
        {
          messageKey: 'task_run_succeeded',
          messageParams: { task: 'purge', trigger: 'scheduled' },
        },
        { messageKey: 'incident_closed', messageParams: { incident: { kind: 'task_not_run' } } },
      ],
    });
  });

  it('[TRV-30] [CA-TRV-09] [CL-TRV-07] [CL-TRV-08] resumes the cut runs of a chained task and of the statistics update as their catch-up runs, with their pass, which their handlers get, their parent run and their competition day', async () => {
    const { execute } = await load();
    const calls: { task: string; cursor: string | null; passId: string }[] = [];
    const resumable = (task: ScheduledTask): ScheduledTask => ({
      ...task,
      run: async ({ cursor, passId }) => {
        calls.push({ task: task.key, cursor, passId });
        return answer({ kind: 'done', result: 'succeeded' } as const)();
      },
    });
    // Detection, chained to the news collection, which succeeded at 03:01 UTC.
    const chained = { kind: 'chained', after: ['news-collection'] } as const;
    const detection = resumable({ ...purge, key: 'detection', schedules: [chained] });
    const [collection] = await db
      .insert(taskRuns)
      .values({
        taskKey: 'news-collection',
        trigger: 'scheduled',
        dueAt: new Date(nov(25, 3)),
        startedAt: new Date(nov(25, 3)),
        finishedAt: new Date(nov(25, 3, 1)),
        result: 'succeeded',
        passId: PASS,
      })
      .returning();
    // Each run wrote its cursor, then its function stopped: detection, due at the
    // collection's end, at 03:02; the day's statistics update, which began its work, at 14:04.
    const cut = { trigger: 'scheduled', passId: PASS } as const;
    await db.insert(taskRuns).values([
      {
        ...cut,
        taskKey: 'detection',
        dueAt: new Date(nov(25, 3, 1)),
        startedAt: new Date(nov(25, 3, 1)),
        progressAt: new Date(nov(25, 3, 2)),
        parentRunId: collection?.id,
        cursor: 'd',
      },
      {
        ...cut,
        taskKey: 'statistics-update',
        dueAt: new Date(nov(25, 14)),
        startedAt: new Date(nov(25, 14)),
        progressAt: new Date(nov(25, 14, 4)),
        competitionDayOn: '2026-11-24',
        cursor: 's',
      },
    ]);
    // No pass comes before 21:05, past detection's margin and the update's cut-off plus its margin.
    const restore = installFakeClock(fixedClock(nov(25, 21, 5)));
    try {
      await execute(db, [detection, resumable(statisticsUpdate)]);
    } finally {
      restore();
    }
    const runs = await db.select().from(taskRuns).orderBy(asc(taskRuns.id));
    const entries = await db.select().from(journalEntries).orderBy(asc(journalEntries.id));
    const resumptions = runs.slice(3);
    expect({
      calls,
      misses: entries.flatMap(({ messageKey, messageParams }) =>
        messageKey === 'task_run_missed' ? [messageParams] : [],
      ),
      resumptions: resumptions.map((run) => ({
        taskKey: run.taskKey,
        trigger: run.trigger,
        dueAt: run.dueAt,
        startedAt: run.startedAt,
        passId: run.passId,
        parentRunId: run.parentRunId,
        competitionDayOn: run.competitionDayOn,
        cursor: run.cursor,
        result: run.result,
      })),
    }).toStrictEqual({
      calls: [
        { task: 'detection', cursor: 'd', passId: PASS },
        { task: 'statistics-update', cursor: 's', passId: PASS },
      ],
      misses: [
        { task: 'detection', dueAt: nov(25, 3, 1) },
        { task: 'statistics-update', dueAt: nov(25, 14) },
      ],
      resumptions: [
        {
          taskKey: 'detection',
          trigger: 'scheduled',
          dueAt: new Date(nov(25, 3, 1)),
          startedAt: new Date(nov(25, 21, 5)),
          passId: PASS,
          parentRunId: collection?.id,
          competitionDayOn: null,
          cursor: 'd',
          result: 'succeeded',
        },
        {
          taskKey: 'statistics-update',
          trigger: 'scheduled',
          dueAt: new Date(nov(25, 14)),
          startedAt: new Date(nov(25, 21, 5)),
          passId: PASS,
          parentRunId: null,
          competitionDayOn: '2026-11-24',
          cursor: 's',
          result: 'succeeded',
        },
      ],
    });
  });

  it('[TRV-31] [CL-TRV-08] starts in the same pass, under its id, the catch-up run of an occurrence that the end of the pass finds missed while budget remains, and no task that came due meanwhile', async () => {
    const { execute } = await load();
    const passAt = nov(25, 4, 59);
    const clock = fixedClock(passAt);
    onTestFinished(installFakeClock(clock));
    // The day's purge failed, and its margin ends at 05:00 UTC, during the pass of 04:59 and
    // after the purge's turn in it.
    await db.insert(taskRuns).values({
      taskKey: 'purge',
      trigger: 'scheduled',
      dueAt: new Date(nov(25, 3)),
      startedAt: new Date(nov(25, 3)),
      finishedAt: new Date(nov(25, 3, 1)),
      result: 'failed',
      passId: PASS,
    });
    // A link check due at 04:59 until it has run, whose run lasts two minutes.
    let isDue = true;
    const slow: ScheduledTask = {
      key: 'link-check',
      schedules: [{ kind: 'computed', nextDueAt: async () => answer(isDue ? passAt : null)() }],
      run: async () => {
        isDue = false;
        clock.advance(2 * MINUTE);
        return answer({ kind: 'done', result: 'succeeded' } as const)();
      },
    };
    // A backup whose owner computes 05:00, which comes during the pass, after the backup's turn:
    // the end of the pass runs only the catch-up run, and the backup waits for the next pass.
    const backup: ScheduledTask = {
      key: 'backup',
      schedules: [{ kind: 'computed', nextDueAt: answer(nov(25, 5)) }],
      run: answer({ kind: 'done', result: 'succeeded' } as const),
    };
    const pass = await execute(db, [backup, slow, purge]);
    const runs = await db.select().from(taskRuns).orderBy(asc(taskRuns.id));
    const entries = await db.select().from(journalEntries).orderBy(asc(journalEntries.id));
    const passId = runs[1]?.passId;
    expect({
      pass,
      runs: runs.slice(1).map(({ taskKey, dueAt, startedAt, passId: id, result }) => ({
        taskKey,
        dueAt,
        startedAt,
        passId: id,
        result,
      })),
      journal: entries.map(({ messageKey }) => messageKey),
    }).toStrictEqual({
      pass: { ok: true, passId },
      runs: [
        {
          taskKey: 'link-check',
          dueAt: new Date(passAt),
          startedAt: new Date(passAt),
          passId,
          result: 'succeeded',
        },
        // The catch-up run, due at the missed occurrence.
        {
          taskKey: 'purge',
          dueAt: new Date(nov(25, 3)),
          startedAt: new Date(nov(25, 5, 1)),
          passId,
          result: 'succeeded',
        },
      ],
      journal: [
        'task_run_succeeded',
        'task_run_missed',
        'incident_opened',
        'task_run_succeeded',
        'incident_closed',
      ],
    });
  });

  it('[TRV-28] [TRV-31] [CL-TRV-07] [CL-TRV-08] journals a catch-up run as postponed only when the run before it ended after its occurrence was missed', async () => {
    const { execute } = await load();
    const clock = fixedClock(nov(25, 5, 5));
    onTestFinished(installFakeClock(clock));
    // Three tasks at 04:00 in Paris, 03:00 UTC, whose occurrence of the 25th is missed at
    // 05:00 UTC, the margin of two hours after it: its run failed at 03:01, then the owner's
    // run, asked at 04:00, failed at 04:30, at 05:00 or at 05:01. Only the last one was still
    // running once the catch-up run was due, and held it back until the pass of 05:05.
    const ownerRunEnds: readonly (readonly [TaskKey, EpochMs])[] = [
      ['purge', nov(25, 4, 30)],
      ['backup', nov(25, 5)],
      ['link-check', nov(25, 5, 1)],
    ];
    const failed = { result: 'failed', passId: PASS } as const;
    const rows = ownerRunEnds.flatMap(([taskKey, endedAt]) => [
      {
        ...failed,
        taskKey,
        trigger: 'scheduled' as const,
        dueAt: new Date(nov(25, 3)),
        startedAt: new Date(nov(25, 3)),
        finishedAt: new Date(nov(25, 3, 1)),
      },
      {
        ...failed,
        taskKey,
        trigger: 'on_demand' as const,
        dueAt: new Date(nov(25, 4)),
        startedAt: new Date(nov(25, 4)),
        finishedAt: new Date(endedAt),
      },
    ]);
    await db.insert(taskRuns).values(rows);
    await execute(
      db,
      ownerRunEnds.map(([key]): ScheduledTask => ({ ...purge, key })),
    );
    const runs = await db.select().from(taskRuns).orderBy(asc(taskRuns.id));
    const entries = await db.select().from(journalEntries).orderBy(asc(journalEntries.id));
    const heldBy = runs.find(
      ({ taskKey, trigger }) => taskKey === 'link-check' && trigger === 'on_demand',
    );
    const keyed = (key: string) => (entry: (typeof entries)[number]) => entry.messageKey === key;
    expect({
      catchUps: runs.slice(rows.length).map(({ taskKey, trigger, dueAt, startedAt, result }) => ({
        taskKey,
        trigger,
        dueAt,
        startedAt,
        result,
      })),
      missed: entries.filter(keyed('task_run_missed')).map(({ messageParams }) => messageParams),
      postponed: entries
        .filter(keyed('task_run_postponed'))
        .map(({ messageParams, occurredAt, taskRunId }) => ({
          messageParams,
          occurredAt,
          taskRunId,
        })),
    }).toStrictEqual({
      catchUps: ownerRunEnds.map(([taskKey]) => ({
        taskKey,
        trigger: 'scheduled',
        dueAt: new Date(nov(25, 3)),
        startedAt: new Date(nov(25, 5, 5)),
        result: 'succeeded',
      })),
      missed: ownerRunEnds.map(([task]) => ({ task, dueAt: nov(25, 3) })),
      postponed: [
        {
          messageParams: { task: 'link-check' },
          occurredAt: new Date(nov(25, 3)),
          taskRunId: heldBy?.id,
        },
      ],
    });
  });

  it('[TRV-31] [TRV-33] [CL-TRV-08] stays to start, due at its missed occurrence, after an on-demand run that starts once the occurrence is missed and fails, and starts at the next pass', async () => {
    const { checkMissedRuns, computeWakePlan, execute } = await load();
    // The purge succeeded on the 24th at 03:00 UTC; its scheduled run of the 25th failed.
    const ran = (dueAt: EpochMs, result: 'succeeded' | 'failed') => ({
      taskKey: 'purge' as const,
      trigger: 'scheduled' as const,
      dueAt: new Date(dueAt),
      startedAt: new Date(dueAt),
      finishedAt: new Date(dueAt + MINUTE),
      result,
      passId: PASS,
    });
    await db.insert(taskRuns).values([ran(nov(24, 3), 'succeeded'), ran(nov(25, 3), 'failed')]);
    const check = await checkMissedRuns(db, [purge], nov(25, 5, 10));
    // The owner's run of 05:20, after the miss, fails too: it stands for no occurrence (TRV-33).
    const asked = ran(nov(25, 5, 20), 'failed');
    await db.insert(taskRuns).values({ ...asked, trigger: 'on_demand' });
    const plan = await computeWakePlan(db, [purge], nov(25, 5, 22));
    const passAt = nov(25, 5, 25);
    onTestFinished(installFakeClock(fixedClock(passAt)));
    await execute(db, [purge]);
    const runs = await db.select().from(taskRuns).orderBy(asc(taskRuns.id));
    const opened = await db.select().from(incidents);
    expect({
      check,
      plan: plan.entries,
      catchUp: runs.slice(3).map((run) => [run.trigger, run.dueAt, run.startedAt, run.result]),
      isClosed: opened.map(({ closedAt }) => closedAt !== null),
    }).toStrictEqual({
      check: { ok: true, caughtUp: ['purge'] },
      plan: [{ task: 'purge', dueAt: nov(25, 3) }],
      catchUp: [['scheduled', new Date(nov(25, 3)), new Date(passAt), 'succeeded']],
      isClosed: [true],
    });
  });
});
