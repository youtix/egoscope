import { and, asc, eq, gte } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  createTestDatabase,
  games,
  getDb,
  getDirectDb,
  incidents,
  outboxFacts,
  taskRuns,
} from '@/lib/db';
import { createFakeStatsSource } from '@/lib/stats-source';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertLeagueSeason,
  noQueryDatabase,
  setOwnerParam,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs, toIsoDate } from '@/lib/time';

import { PRODUCTION_HANDLERS } from './registry';
import { runStatisticsUpdate } from './statistics-update';
import {
  competitionDayOfRun,
  recentRunsOf,
  statisticsUpdateGuard,
} from './statistics-update-guard';

import type { Database } from '@/lib/db';
import type { StatsSourceAccess } from '@/lib/stats-source';
import type { NoQueryDatabase } from '@/lib/testing';
import type { WakeProbe } from '@/lib/wake-plan';

vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDb: vi.fn(),
  getDirectDb: vi.fn(),
}));

// The source that the guard asks for: the test's own once it sets one, none configured before.
const holder = vi.hoisted(() => ({ access: null as StatsSourceAccess | null }));
vi.mock(import('@/lib/stats-source'), async (importOriginal) => ({
  ...(await importOriginal()),
  statsSource: vi.fn(
    (): StatsSourceAccess => holder.access ?? { ok: false, error: { kind: 'not_configured' } },
  ),
}));

/** What `after` takes: a promise, or a callback that Next.js calls once the response is sent. */
type AfterTask = Promise<unknown> | (() => unknown);

const scheduled = vi.hoisted(() => ({ after: vi.fn<(task: AfterTask) => void>() }));
vi.mock(import('next/server'), () => scheduled);

const PROCESS_FAKE = Symbol.for('egoscope.runtime-cache.process-fake');
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const nov = (day: number, hour: number, minute = 0) =>
  toEpochMs(Date.UTC(2026, 10, day, hour, minute));
// The update due on 8 November 2026 at 15:00 in Paris, for the games of the 7th, whose
// threshold is three hours after 19:30 in New York; the fake refreshed at 12:30 UTC.
const DUE = nov(8, 14);
const THRESHOLD = nov(8, 3, 30);
const DAY = toIsoDate('2026-11-07');
const SEASON = '2026-27';
const PASS = '3b7d1f5a-9c24-4e68-a013-5f2c8b6d4e97';
const PROBE: WakeProbe = {
  kind: 'stats-source-refresh',
  dueAt: DUE,
  state: { threshold: THRESHOLD, intervalMinutes: 60 },
};

/** Puts a fresh fake behind the port for the test, refreshed at `refreshedAt` when given. */
function serve(refreshedAt?: number) {
  const source = createFakeStatsSource();
  if (refreshedAt !== undefined) {
    source.refresh(toEpochMs(refreshedAt));
  }
  holder.access = { ok: true, source };
  return source;
}

/** The scheduler and the registry as a deployment loads them, over the process's fake cache. */
async function load() {
  vi.resetModules();
  vi.stubEnv('EGOSCOPE_FAKES', 'runtime-cache');
  vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_test');
  vi.stubGlobal(PROCESS_FAKE, undefined);
  const { decide, execute, requestRun } = await import('@/lib/scheduler');
  const { PRODUCTION_HANDLERS: handlers, registry } = await import('./registry');
  const updateAlone = registry(1).filter(({ key }) => key === 'statistics-update');
  return { decide, execute, requestRun, handlers, registry, updateAlone };
}

describe('the ready guard of the statistics update', () => {
  let stub: NoQueryDatabase;

  beforeEach(() => {
    stub = noQueryDatabase();
    vi.mocked(getDb).mockResolvedValue({ ok: true, db: stub.db });
    vi.mocked(getDirectDb).mockResolvedValue({ ok: true, db: stub.db });
    const restoreClock = installFakeClock(fixedClock(DUE));
    return () => {
      restoreClock();
      holder.access = null;
    };
  });

  /** What the code under test asked of the database: nothing, for a path that stays off it. */
  const databaseUse = () => ({
    opened: vi.mocked(getDb).mock.calls.length + vi.mocked(getDirectDb).mock.calls.length,
    attempts: stub.attempts(),
  });
  const NO_DATABASE = { opened: 0, attempts: [] };

  it('[CL-TRV-23] [STA-32] probes the configured source at the instant of the tick, without the database: a refresh past the threshold is found, an earlier one gives the next call an interval later', async () => {
    serve();
    await expect(statisticsUpdateGuard.call(PROBE, DUE)).resolves.toStrictEqual({ found: true });

    serve(nov(8, 3));
    await expect(
      statisticsUpdateGuard.call(PROBE, toEpochMs(DUE + 5 * MINUTE)),
    ).resolves.toStrictEqual({
      found: false,
      next: {
        ...PROBE,
        dueAt: DUE + HOUR,
        state: { ...PROBE.state, version: 'publication r2' },
      },
    });
    expect(databaseUse()).toStrictEqual(NO_DATABASE);
  });

  it('[CL-TRV-23] [TRV-30] lets the run go while no source is configured, the probe without the database', async () => {
    const run = { id: 1, dueAt: DUE, startedAt: DUE };
    await expect(statisticsUpdateGuard.call(PROBE, DUE)).resolves.toStrictEqual({ found: true });
    await expect(statisticsUpdateGuard.check(stub.db, run, DUE)).resolves.toStrictEqual({
      ready: true,
    });
    expect(databaseUse()).toStrictEqual(NO_DATABASE);
  });

  it('[CL-TRV-23] is the guard that the application registers for the update', () => {
    expect(PRODUCTION_HANDLERS['statistics-update'].readyGuard).toBe(statisticsUpdateGuard);
  });

  it("[CL-TRV-23] [TRV-13] keeps the ticks of the application's update off the database until its probe finds the refresh, one call an interval", async () => {
    const source = serve(nov(8, 3));
    const reads = vi.spyOn(source, 'getPublication');
    const { decide, registry } = await load();
    const { writePlan } = await import('@/lib/wake-plan');
    const at = (minutes: number) => toEpochMs(DUE + minutes * MINUTE);
    await writePlan({ computedAt: DUE, entries: [], probes: [PROBE] });

    const decisions = [await decide(registry(1), DUE), await decide(registry(1), at(30))];
    source.refresh(nov(8, 14, 40));
    // Still within the hour of the plan, after which a pass comes whatever the probe finds.
    decisions.push(await decide(registry(1), at(59)));
    await writePlan({
      computedAt: at(59),
      entries: [],
      probes: [{ ...PROBE, dueAt: at(60) }],
    });
    decisions.push(await decide(registry(1), at(60)));

    expect({ decisions, reads: reads.mock.calls.length, ...databaseUse() }).toStrictEqual({
      decisions: [
        { kind: 'idle' },
        { kind: 'idle' },
        { kind: 'idle' },
        { kind: 'database', reason: 'probe' },
      ],
      reads: 2,
      ...NO_DATABASE,
    });
  });
});

describe('what an update reads of its runs', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(DUE)));
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
    onTestFinished(() => {
      holder.access = null;
    });
  }, DATABASE_TEST_TIMEOUT_MS);

  type RunFields = Partial<typeof taskRuns.$inferInsert>;

  /** A run of the update that ended as succeeded an hour after its start, unless `fields` says otherwise. */
  const insertRun = async (fields: RunFields = {}): Promise<number> => {
    const startedAt = fields.startedAt ?? new Date(DUE);
    const [run] = await db
      .insert(taskRuns)
      .values({
        taskKey: 'statistics-update',
        trigger: 'scheduled',
        dueAt: startedAt,
        startedAt,
        finishedAt: new Date(startedAt.getTime() + HOUR),
        result: 'succeeded',
        passId: PASS,
        ...fields,
      })
      .returning({ id: taskRuns.id });
    return run?.id ?? 0;
  };
  /** A run of the update of the competition day `on` of November, started the day after at 15:00 in Paris. */
  const runOf = async (day: number, fields: RunFields = {}): Promise<number> =>
    insertRun({
      competitionDayOn: `2026-11-${String(day).padStart(2, '0')}`,
      startedAt: new Date(nov(day + 1, 14)),
      ...fields,
    });
  const RUNNING = { finishedAt: null, result: null } as const;
  /** The competition days that the run of the 7th reads, in the order read. */
  const daysRead = async (competitionDay = DAY) => {
    const runs = await recentRunsOf(db, { runId: 0, competitionDay });
    return runs.map(({ competitionDayOn }) => competitionDayOn);
  };
  const setGamesOf = async (day: string, status: 'postponed' | 'canceled') =>
    db
      .update(games)
      .set({ status, homeScore: null, awayScore: null, overtimeCount: null, consolidatedAt: null })
      .where(eq(games.gameDayOn, day));

  it('[CL-TRV-23] [STA-32] checks the configured source for the run that waits, at the instant of the pass: it waits with its probe, and goes once the refresh is past the threshold of its competition day', async () => {
    await insertLeagueSeason(db, SEASON);
    const source = serve(nov(8, 3));
    const run = { id: 1, dueAt: DUE, startedAt: DUE };
    const at = toEpochMs(DUE + 5 * MINUTE);

    await expect(statisticsUpdateGuard.check(db, run, at)).resolves.toStrictEqual({
      ready: false,
      probe: {
        ...PROBE,
        dueAt: at + HOUR,
        state: { ...PROBE.state, version: 'publication r2' },
      },
    });

    source.refresh(nov(8, 14, 30));
    await expect(statisticsUpdateGuard.check(db, run, toEpochMs(at + HOUR))).resolves.toStrictEqual(
      { ready: true },
    );
  });

  it('[STA-32] [CL-TRV-23] [TRV-30] judges the US date before its due instant, or the day that its row holds, which a resumed run keeps when it is due later', async () => {
    const fresh = await insertRun({ dueAt: new Date(DUE), startedAt: new Date(nov(10, 14)) });
    const resumed = await insertRun({ dueAt: new Date(DUE), competitionDayOn: '2026-11-05' });
    expect([
      await competitionDayOfRun(db, fresh),
      await competitionDayOfRun(db, resumed),
    ]).toStrictEqual(['2026-11-07', '2026-11-05']);
    await expect(competitionDayOfRun(db, resumed + 1)).rejects.toThrow(
      `The statistics update has no run ${String(resumed + 1)}.`,
    );
  });

  it('[CL-TRV-23] reads the runs of the update from the first day that the series can reach, newest first, itself and the runs without a day left out', async () => {
    // Two late days open the incident: the series reaches the 5th, the day with games before the 7th.
    await insertLeagueSeason(db, SEASON);
    await runOf(4);
    await runOf(5, { result: 'source_late' });
    await runOf(6);
    await runOf(6, { trigger: 'on_demand', result: 'failed' });
    await insertRun({ trigger: 'on_demand' });
    await insertRun({ taskKey: 'purge', startedAt: new Date(nov(7, 3)) });
    await runOf(7, { trigger: 'on_demand', startedAt: new Date(nov(8, 9)), result: 'interrupted' });
    const itself = await runOf(7, RUNNING);

    await expect(recentRunsOf(db, { runId: itself, competitionDay: DAY })).resolves.toStrictEqual([
      { competitionDayOn: '2026-11-07', trigger: 'on_demand', result: 'interrupted' },
      // Two runs that started at the same instant: the one written last first.
      { competitionDayOn: '2026-11-06', trigger: 'on_demand', result: 'failed' },
      { competitionDayOn: '2026-11-06', trigger: 'scheduled', result: 'succeeded' },
      { competitionDayOn: '2026-11-05', trigger: 'scheduled', result: 'source_late' },
    ]);
  });

  it('[CL-TRV-23] counts the days that it reads in days with games: a postponed or a canceled one makes it read further back', async () => {
    await insertLeagueSeason(db, SEASON);
    for (const day of [3, 4, 5]) {
      await runOf(day);
    }
    await setGamesOf('2026-11-05', 'postponed');
    await expect(daysRead()).resolves.toStrictEqual(['2026-11-05', '2026-11-04']);
    await setGamesOf('2026-11-04', 'canceled');
    await runOf(1);
    await expect(daysRead()).resolves.toStrictEqual([
      '2026-11-05',
      '2026-11-04',
      '2026-11-03',
      '2026-11-01',
    ]);
  });

  it('[CL-TRV-23] reads as far as the late days that open the incident ask: only the day itself for one, three days with games back for four, and every day known when there are fewer', async () => {
    await insertLeagueSeason(db, SEASON);
    await insertRun({ competitionDayOn: '2026-10-19', startedAt: new Date(nov(1, 1)) });
    await insertRun({ competitionDayOn: '2026-10-20', startedAt: new Date(nov(1, 2)) });
    for (const day of [1, 4, 5, 6, 7]) {
      await runOf(day);
    }
    const late = 'scheduler.statsLateDaysBeforeIncident';
    await setOwnerParam(db, late, 1);
    await expect(daysRead()).resolves.toStrictEqual(['2026-11-07']);
    await setOwnerParam(db, late, 4);
    await expect(daysRead()).resolves.toStrictEqual([
      '2026-11-07',
      '2026-11-06',
      '2026-11-05',
      '2026-11-04',
      '2026-11-01',
    ]);
    // Before 26 October, only the 20th and the 23rd have games; before the 20th, none.
    const all = [
      '2026-11-07',
      '2026-11-06',
      '2026-11-05',
      '2026-11-04',
      '2026-11-01',
      '2026-10-20',
    ];
    await setOwnerParam(db, late, 7);
    await expect(daysRead(toIsoDate('2026-10-26'))).resolves.toStrictEqual(all);
    await expect(daysRead(toIsoDate('2026-10-20'))).resolves.toStrictEqual(all);
  });
});

/** Runs the pass that `requestRun` left for after the response. */
async function afterResponse(): Promise<void> {
  const task = scheduled.after.mock.calls[0]?.[0];
  await (typeof task === 'function' ? task() : task);
}

describe('the runs of the statistics update', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  const BEFORE_THRESHOLD = nov(8, 3);
  const SINCE = new Date(nov(8, 0));
  let db: Database;
  let at: number;

  beforeEach(async () => {
    at = DUE;
    // Each read of the clock moves it, so that a pass whose chunks never end spends its budget.
    const restoreClock = installFakeClock({
      now: () => {
        at += 100;
        return toEpochMs(at);
      },
    });
    const database = await createTestDatabase();
    db = database.db;
    await insertLeagueSeason(db, SEASON);
    scheduled.after.mockClear();
    return async () => {
      restoreClock();
      holder.access = null;
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  /** The runs of the update due from 8 November on, oldest first: not the one of the day before. */
  const runsRead = async () =>
    db
      .select({
        trigger: taskRuns.trigger,
        result: taskRuns.result,
        day: taskRuns.competitionDayOn,
        refresh: taskRuns.lastRefreshSeenAt,
      })
      .from(taskRuns)
      .where(and(eq(taskRuns.taskKey, 'statistics-update'), gte(taskRuns.dueAt, SINCE)))
      .orderBy(asc(taskRuns.id));
  /** The run of the day before, which succeeded, so that no scheduled run is due before 15:00. */
  const insertDayBefore = async () =>
    db.insert(taskRuns).values({
      taskKey: 'statistics-update',
      trigger: 'scheduled',
      dueAt: new Date(nov(7, 14)),
      startedAt: new Date(nov(7, 14)),
      finishedAt: new Date(nov(7, 14)),
      result: 'succeeded',
      passId: PASS,
      competitionDayOn: '2026-11-06',
    });

  it('[CL-TRV-23] [STA-32] waits from its start time, reading no file, until the source refreshed past the threshold, then runs once for its competition day', async () => {
    const { execute, updateAlone } = await load();
    const source = serve(BEFORE_THRESHOLD);
    const files = vi.spyOn(source, 'getSeasonGames');
    await insertDayBefore();
    /** The runs, and whether a file was read, after the pass of `instant`. */
    const passAt = async (instant: number) => {
      at = instant;
      await execute(db, updateAlone);
      return { runs: await runsRead(), hasReadFiles: files.mock.calls.length > 0 };
    };
    const landed = nov(8, 14, 30);

    const passes = [await passAt(nov(8, 13, 50)), await passAt(DUE)];
    source.refresh(landed);
    passes.push(await passAt(nov(8, 15, 1)), await passAt(nov(9, 13, 50)));

    const waiting = { trigger: 'scheduled', result: null, day: null, refresh: null };
    const ended = {
      trigger: 'scheduled',
      result: 'succeeded',
      day: '2026-11-07',
      refresh: new Date(landed),
    };
    expect(passes).toStrictEqual([
      { runs: [], hasReadFiles: false },
      { runs: [waiting], hasReadFiles: false },
      { runs: [ended], hasReadFiles: true },
      { runs: [ended], hasReadFiles: true },
    ]);
  });

  it('[CL-TRV-23] [STA-32] fetches what is published at the cut-off and ends source late, with its day and the last refresh seen', async () => {
    const { execute, updateAlone } = await load();
    const files = vi.spyOn(serve(BEFORE_THRESHOLD), 'getSeasonGames');
    await execute(db, updateAlone);
    at = nov(8, 18, 59);
    await execute(db, updateAlone);
    expect(files).not.toHaveBeenCalled();

    at = nov(8, 19);
    await execute(db, updateAlone);

    expect(await runsRead()).toStrictEqual([
      {
        trigger: 'scheduled',
        result: 'source_late',
        day: '2026-11-07',
        refresh: new Date(BEFORE_THRESHOLD),
      },
    ]);
    expect(files).toHaveBeenCalled();
  });

  it('[TRV-33] [CL-TRV-30] runs the update that the owner asks for in the pass after the response, and refuses it while the task is only a placeholder', async () => {
    await insertDayBefore();
    at = nov(8, 13);
    serve();
    const { requestRun, handlers, registry } = await load();
    const { notYetImplemented } = await import('./not-yet-implemented');
    const placeholder = registry(1, {
      ...handlers,
      'statistics-update': { run: notYetImplemented },
    });
    expect(await requestRun(db, placeholder, 'statistics-update')).toStrictEqual({
      ok: false,
      error: { kind: 'inactive_task' },
    });

    expect(await requestRun(db, registry(1), 'statistics-update')).toStrictEqual({
      ok: true,
      deferred: false,
    });
    await afterResponse();

    expect(await runsRead()).toStrictEqual([
      {
        trigger: 'on_demand',
        result: 'succeeded',
        day: '2026-11-07',
        refresh: new Date(nov(8, 12, 30)),
      },
    ]);
  });

  it('[TRV-33] [CL-TRV-30] [CL-TRV-23] never makes a manual run wait for the source: without a refresh it fetches at once and ends source late, never succeeded', async () => {
    await insertDayBefore();
    at = nov(8, 13);
    const files = vi.spyOn(serve(BEFORE_THRESHOLD), 'getSeasonGames');
    const { requestRun, updateAlone } = await load();
    await requestRun(db, updateAlone, 'statistics-update');
    await afterResponse();

    expect(await runsRead()).toStrictEqual([
      {
        trigger: 'on_demand',
        result: 'source_late',
        day: '2026-11-07',
        refresh: new Date(BEFORE_THRESHOLD),
      },
    ]);
    expect(files).toHaveBeenCalled();
  });

  it('[TRV-29] [CA-TRV-08] [CL-TRV-23] opens "Stats source unavailable" on the second late day with one fact, and the run by hand of the same day, late too, leaves both as they are', async () => {
    const { execute, requestRun, updateAlone } = await load();
    // The last refresh comes before the threshold of the 5th; the 6th has no game.
    const lastRefresh = nov(6, 3);
    serve(lastRefresh);
    const state = async () => ({
      incidents: await db.select().from(incidents),
      facts: await db.select().from(outboxFacts),
    });
    for (const instant of [nov(6, 19), nov(7, 14), DUE]) {
      at = instant;
      await execute(db, updateAlone);
    }
    expect(await state()).toStrictEqual({ incidents: [], facts: [] });
    at = nov(8, 19);
    await execute(db, updateAlone);
    const opened = await state();

    await requestRun(db, updateAlone, 'statistics-update');
    await afterResponse();

    expect(await state()).toStrictEqual(opened);
    expect(opened).toMatchObject({
      incidents: [{ causeKey: 'source_late', status: 'open', openedAt: new Date(lastRefresh) }],
      facts: [{ kind: 'incident_opened', incidentId: opened.incidents[0]?.id }],
    });
    const runs = await runsRead();
    const results = runs.map(({ trigger, result }) => `${trigger} ${String(result)}`);
    expect(results).toStrictEqual(['scheduled source_late', 'on_demand source_late']);
  });

  it('[TRV-30] [CL-TRV-23] resumes a run cut after its first chunk from its cursor, in a new row with its day, its last refresh and its result, the publication read once in all although it holds no refresh', async () => {
    // At the cut-off, the last refresh is still too early: a second plan would read it again.
    const cutOff = nov(8, 19);
    const source = serve(BEFORE_THRESHOLD);
    const publications = vi.spyOn(source, 'getPublication');
    const files = vi.spyOn(source, 'getSeasonGames');
    const startedAt = new Date(cutOff);
    const [cut] = await db
      .insert(taskRuns)
      .values({
        taskKey: 'statistics-update',
        trigger: 'scheduled',
        dueAt: new Date(DUE),
        startedAt,
        passId: PASS,
      })
      .returning();
    const first = await runStatisticsUpdate({
      db,
      now: cutOff,
      budget: { endsAt: toEpochMs(cutOff + HOUR) },
      passId: PASS,
      cursor: null,
      trigger: 'scheduled',
      runId: cut?.id ?? 0,
    });
    // The scheduler keeps the cursor of each chunk and marks its progress; the process then dies.
    await db
      .update(taskRuns)
      .set({ cursor: first.kind === 'more' ? first.cursor : null, progressAt: startedAt })
      .where(eq(taskRuns.taskKey, 'statistics-update'));
    expect(files).not.toHaveBeenCalled();

    // Past the ten minutes after which a run without progress is stale.
    at = nov(8, 19, 20);
    const { execute, updateAlone } = await load();
    await execute(db, updateAlone);

    const judged = { trigger: 'scheduled', day: '2026-11-07', refresh: new Date(BEFORE_THRESHOLD) };
    expect(await runsRead()).toStrictEqual([
      { ...judged, result: 'interrupted' },
      { ...judged, result: 'source_late' },
    ]);
    expect(publications).toHaveBeenCalledOnce();
    expect(files).toHaveBeenCalled();
  });
});
