import { asc, eq } from 'drizzle-orm';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase, incidents, journalEntries, taskRuns } from '@/lib/db';
import { DATABASE_TEST_TIMEOUT_MS } from '@/lib/testing';
import { fixedClock, installFakeClock, now, toEpochMs } from '@/lib/time';

import type { Database } from '@/lib/db';
import type { ChunkOutcome } from '@/lib/scheduler';
import type { HandlerTable, TaskHandlers } from '@/lib/tasks';
import type { EpochMs } from '@/lib/time';

type AfterTask = Promise<unknown> | (() => unknown);

const { after, getDb } = vi.hoisted(() => ({
  after: vi.fn<(task: AfterTask) => void>(),
  getDb: vi.fn(),
}));
// `after()` only works inside a Next.js request: here each tick runs the work it was given.
vi.mock(import('next/server'), async (importOriginal) => ({ ...(await importOriginal()), after }));
vi.mock(import('@/lib/db'), async (importOriginal) => ({ ...(await importOriginal()), getDb }));

const PROCESS_FAKE = Symbol.for('egoscope.runtime-cache.process-fake');
const INSTANCE_COUNTERS = Symbol.for('egoscope.wake-plan.instance-counters');
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const MINUTES_PER_HOUR = 60;
const TICKS_A_DAY_EVERY_5_MINUTES = 288;
const TICKS_A_DAY_EVERY_15_MINUTES = 96;
const CADENCE_MINUTES = 15;
// The jitter of the k-th tick of a 15-minute cadence: 7k minutes modulo 15, from 0 to 14.
const JITTER_STEP_MINUTES = 7;
// Midnight of Monday 30 November 2026 in Paris, the owner's zone by default (UTC+1).
const MIDNIGHT = toEpochMs(Date.UTC(2026, 10, 29, 23));
/** The instant of `hour`:`minute` on that Monday in Paris. */
const paris = (hour: number, minute = 0) =>
  toEpochMs(MIDNIGHT + (hour * MINUTES_PER_HOUR + minute) * MINUTE);
// The statistics source refreshes at 15:37; the probe asks it again 30 minutes later.
const SOURCE_REFRESH = paris(15, 37);
const PROBE_INTERVAL = 30 * MINUTE;

const succeed = async (): Promise<ChunkOutcome> => {
  await Promise.resolve();
  return { kind: 'done', result: 'succeeded' };
};
const nothingDue = async () => {
  await Promise.resolve();
  return null;
};
const ran: TaskHandlers = { run: succeed };
const dueInstant: TaskHandlers = { run: succeed, nextDueAt: nothingDue };

const HANDLERS: HandlerTable = {
  'statistics-update': {
    run: succeed,
    readyGuard: {
      call: async (probe, at) => {
        await Promise.resolve();
        return at >= SOURCE_REFRESH
          ? { found: true }
          : { found: false, next: { ...probe, dueAt: toEpochMs(at + PROBE_INTERVAL) } };
      },
      check: async (_db, _run, at) => {
        await Promise.resolve();
        return at >= SOURCE_REFRESH
          ? { ready: true }
          : {
              ready: false,
              probe: {
                kind: 'stats-source-refresh',
                dueAt: toEpochMs(at + PROBE_INTERVAL),
                state: {},
              },
            };
      },
    },
  },
  'statistics-fetch': dueInstant,
  'news-collection': ran,
  detection: ran,
  'classification-resume': dueInstant,
  'calendar-derivation': dueInstant,
  recalculation: dueInstant,
  'link-check': dueInstant,
  purge: ran,
  backup: ran,
  'game-tracking': dueInstant,
  'notification-dispatch': dueInstant,
};

// The handlers of the ticks under test, which `tickThrough` sets.
const served: { handlers: HandlerTable } = { handlers: HANDLERS };
// Every task of Lot 2 built: the ticks run the registry of the handlers served.
vi.mock(import('@/lib/tasks'), async (importOriginal) => {
  const tasks = await importOriginal();
  return { ...tasks, registry: () => tasks.registry(2, served.handlers) };
});

/** The Paris clock time of `instant` on that Monday, `HH:MM`. */
function clockTime(instant: number): string {
  const minutes = (instant - MIDNIGHT) / MINUTE;
  const hours = String(Math.floor(minutes / MINUTES_PER_HOUR)).padStart(2, '0');
  return `${hours}:${String(minutes % MINUTES_PER_HOUR).padStart(2, '0')}`;
}

/** Runs the work that a tick left to `after()`, as the host does. */
async function runAfterWork(): Promise<void> {
  const work = [...after.mock.calls];
  after.mockClear();
  for (const [task] of work) {
    await (typeof task === 'function' ? task() : task);
  }
}

/**
 * Ticks at each of `ticks` on a server instance of its own, over the process's fake cache,
 * with the tasks of `handlers`, and gives when a tick opened the database, the runs, the missed runs that were journaled
 * and the "task not run" incidents.
 */
async function tickThrough(ticks: readonly EpochMs[], handlers: HandlerTable = HANDLERS) {
  served.handlers = handlers;
  vi.resetModules();
  vi.stubEnv('EGOSCOPE_FAKES', 'runtime-cache');
  vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_test');
  vi.stubGlobal(PROCESS_FAKE, undefined);
  vi.stubGlobal(INSTANCE_COUNTERS, undefined);
  const { continueTick } = await import('./tick');
  const database = await createTestDatabase();
  onTestFinished(database.close);
  const db: Database = database.db;
  const opened: string[] = [];
  getDb.mockImplementation(async () => {
    await Promise.resolve();
    opened.push(clockTime(now()));
    return { ok: true, db };
  });
  const clock = fixedClock(ticks[0] ?? MIDNIGHT);
  onTestFinished(installFakeClock(clock));
  for (const at of ticks) {
    clock.advance(at - clock.now());
    await continueTick('cloudflare', at);
    await runAfterWork();
  }
  const runs = await db.select().from(taskRuns).orderBy(asc(taskRuns.id));
  const ranAt = new Map<string, string[]>();
  for (const { taskKey, finishedAt, result } of runs) {
    const time =
      finishedAt === null ? 'unfinished' : `${clockTime(finishedAt.getTime())} ${result ?? ''}`;
    ranAt.set(time, [...(ranAt.get(time) ?? []), taskKey]);
  }
  return {
    opened,
    ranAt: [...ranAt],
    statisticsUpdates: runs
      .filter(({ taskKey }) => taskKey === 'statistics-update')
      .map(({ dueAt, startedAt, progressAt, finishedAt }) => ({
        dueAt,
        startedAt,
        progressAt,
        finishedAt,
      })),
    onDemand: runs
      .filter(({ trigger }) => trigger === 'on_demand')
      .map(({ taskKey, startedAt, finishedAt, result }) => ({
        taskKey,
        startedAt,
        finishedAt,
        result,
      })),
    missed: await db.$count(journalEntries, eq(journalEntries.messageKey, 'task_run_missed')),
    incidents: await db.$count(incidents),
  };
}

const LOT_2_TIMED_AND_CHAINED = [
  'statistics-update',
  'news-collection',
  'detection',
  'calendar-derivation',
  'purge',
  'backup',
  'game-tracking',
  'notification-dispatch',
];
const COLLECTION_CHAIN = [
  'news-collection',
  'detection',
  'calendar-derivation',
  'game-tracking',
  'notification-dispatch',
];
const STATISTICS_CHAIN = [
  'statistics-update',
  'calendar-derivation',
  'game-tracking',
  'notification-dispatch',
];

describe('a day of ticks', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[TRV-25] [TRV-26] [CL-TRV-23] runs each task when it is due, its chain in the same pass, and opens the database for a pass only, at a 5-minute cadence', async () => {
    const ticks = Array.from({ length: TICKS_A_DAY_EVERY_5_MINUTES }, (_, k) => paris(0, 5 * k));

    const day = await tickThrough(ticks);

    // The first tick finds no plan; then a pass comes when work is due, when the probe of
    // the statistics source finds it refreshed, and when the plan is older than an hour.
    expect(day.opened).toStrictEqual([
      '00:00',
      '01:05',
      '02:10',
      '03:15',
      '04:00',
      '05:00',
      '06:05',
      '07:10',
      '08:15',
      '09:20',
      '10:25',
      '11:30',
      '12:35',
      '13:40',
      '14:45',
      '15:00',
      '16:00',
      '16:30',
      '17:35',
      '18:40',
      '19:45',
      '20:50',
      '21:55',
      '23:00',
    ]);
    expect(day.ranAt).toStrictEqual([
      ['00:00 succeeded', LOT_2_TIMED_AND_CHAINED],
      ['04:00 succeeded', ['purge', 'notification-dispatch']],
      ['05:00 succeeded', ['backup', 'notification-dispatch']],
      ['16:00 succeeded', STATISTICS_CHAIN],
      ['16:30 succeeded', COLLECTION_CHAIN],
      ['23:00 succeeded', COLLECTION_CHAIN],
    ]);
    // The update of Sunday's occurrence ran at once, past its cut-off; Monday's waited in its
    // ready guard from 15:00 until the probe found the source refreshed.
    expect(day.statisticsUpdates).toStrictEqual([
      {
        dueAt: new Date(paris(15) - DAY),
        startedAt: new Date(paris(0)),
        progressAt: new Date(paris(0)),
        finishedAt: new Date(paris(0)),
      },
      {
        dueAt: new Date(paris(15)),
        startedAt: new Date(paris(15)),
        progressAt: new Date(paris(16)),
        finishedAt: new Date(paris(16)),
      },
    ]);
    expect({ missed: day.missed, incidents: day.incidents }).toStrictEqual({
      missed: 0,
      incidents: 0,
    });
  });

  it('[TRV-25] [TRV-26] [CL-TRV-23] runs each task at the first tick after it is due, at a 15-minute cadence with jitter', async () => {
    const ticks = Array.from({ length: TICKS_A_DAY_EVERY_15_MINUTES }, (_, k) =>
      paris(0, CADENCE_MINUTES * k + ((JITTER_STEP_MINUTES * k) % CADENCE_MINUTES)),
    );

    const day = await tickThrough(ticks);

    expect(day.opened).toStrictEqual([
      '00:00',
      '01:13',
      '02:18',
      '03:38',
      '04:07',
      '05:05',
      '06:25',
      '07:30',
      '08:43',
      '09:48',
      '11:08',
      '12:28',
      '13:33',
      '14:53',
      '15:00',
      '15:44',
      '16:42',
      '17:47',
      '19:07',
      '20:27',
      '21:32',
      '22:52',
      '23:14',
    ]);
    expect(day.ranAt).toStrictEqual([
      ['00:00 succeeded', LOT_2_TIMED_AND_CHAINED],
      ['04:07 succeeded', ['purge', 'notification-dispatch']],
      ['05:05 succeeded', ['backup', 'notification-dispatch']],
      ['15:44 succeeded', STATISTICS_CHAIN],
      ['16:42 succeeded', COLLECTION_CHAIN],
      ['23:14 succeeded', COLLECTION_CHAIN],
    ]);
    expect(
      day.statisticsUpdates.map(({ dueAt, finishedAt }) => ({ dueAt, finishedAt })),
    ).toStrictEqual([
      { dueAt: new Date(paris(15) - DAY), finishedAt: new Date(paris(0)) },
      { dueAt: new Date(paris(15)), finishedAt: new Date(paris(15, 44)) },
    ]);
    expect({ missed: day.missed, incidents: day.incidents }).toStrictEqual({
      missed: 0,
      incidents: 0,
    });
  });
});

describe("a task's own probe", { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[TRV-25] [TRV-13] keeps the ticks off the database until it finds work, then runs its task on demand, once, in one pass, and is not made once its state is null', async () => {
    // An update reaches Telegram at 00:10, while a link code is pending until a run reads it.
    const updateAt = paris(0, 10);
    const state = { codeHash: 'c0de', offset: 12 };
    let isPending = true;
    const passes: string[] = [];
    const calls: unknown[] = [];
    const handlers: HandlerTable = {
      ...HANDLERS,
      'notification-dispatch': {
        ...dueInstant,
        run: async (context) => {
          isPending &&= context.now < updateAt;
          return succeed();
        },
        probe: {
          kind: 'telegram-polling',
          state: async (_db, at) => {
            await Promise.resolve();
            passes.push(clockTime(at));
            return isPending ? state : null;
          },
          call: async (probe, at) => {
            await Promise.resolve();
            calls.push({ probe, at: clockTime(at) });
            return at >= updateAt ? { found: true } : { found: false, next: probe };
          },
        },
      },
    };

    const ticks = await tickThrough([paris(0), paris(0, 5), updateAt, paris(0, 15)], handlers);

    const probe = { kind: 'telegram-polling', dueAt: paris(0), state };
    expect(calls).toStrictEqual([
      { probe, at: '00:05' },
      { probe, at: '00:10' },
    ]);
    expect(ticks.opened).toStrictEqual(['00:00', '00:10']);
    // The state is read once a pass: the tick that found the update opened one pass alone.
    expect(passes).toStrictEqual(['00:00', '00:10']);
    expect(ticks.ranAt).toStrictEqual([
      ['00:00 succeeded', LOT_2_TIMED_AND_CHAINED],
      ['00:10 succeeded', ['notification-dispatch']],
    ]);
    expect(ticks.onDemand).toStrictEqual([
      {
        taskKey: 'notification-dispatch',
        startedAt: new Date(updateAt),
        finishedAt: new Date(updateAt),
        result: 'succeeded',
      },
    ]);
  });
});
