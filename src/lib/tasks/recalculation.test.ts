import { and, asc, eq, isNull } from 'drizzle-orm';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  boxScores,
  createTestDatabase,
  games,
  journalEntries,
  recalculationJobs,
  serveTestDatabase,
  taskRuns,
} from '@/lib/db';
import { nextDueAt, requestFullRecalculation } from '@/lib/sensitivity';
import { statsSource } from '@/lib/stats-source';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertBoxScores,
  insertEventSource,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertLeagueSeason,
  insertPlayer,
  insertRequest,
  MEDIA_STORM,
} from '@/lib/testing';
import { fixedClock, gameDay, installFakeClock, toEpochMs } from '@/lib/time';

import { runRecalculation } from './recalculation';

import type { Database } from '@/lib/db';
import type { TaskContext } from '@/lib/scheduler';
import type { RegroupingReactions } from '@/lib/sensitivity';
import type { StatsSourceAccess } from '@/lib/stats-source';
import type { EpochMs } from '@/lib/time';

// Every call to the statistics source goes to the shared fake, which a test may refuse once.
vi.mock(import('@/lib/stats-source'), async (importOriginal) => {
  const original = await importOriginal();
  const access = (): StatsSourceAccess => ({ ok: true, source: original.fakeStatsSource() });
  return { ...original, statsSource: vi.fn(access) };
});

/** What `after` takes: a promise, or a callback that Next.js calls once the response is sent. */
type AfterTask = Promise<unknown> | (() => unknown);

const scheduled = vi.hoisted(() => ({ after: vi.fn<(task: AfterTask) => void>() }));
vi.mock(import('next/server'), () => scheduled);

// 1 July 2025 at noon UTC, after the season of the cases: the clock of every run.
const T = toEpochMs(Date.UTC(2025, 6, 1, 12));
// A budget that ends with the clock, so that each call does one unit, and one an hour later.
const CUT = T;
const LATER = toEpochMs(T + 3_600_000);
const DAY_MS = 86_400_000;
// The step of the clock that an on-demand pass reads: 25 reads end the pass's budget of 240 s.
const CLOCK_STEP_MS = 10_000;
const SEASON = '2024-25';
const PERIOD = [{ eventTypeId: MEDIA_STORM, startOn: '2023-10-24', endOn: '2025-06-02' }];
const STORM_COUNT = 2;
const PASS = '00000000-0000-4000-8000-000000000004';
const PROCESS_FAKE = Symbol.for('egoscope.runtime-cache.process-fake');

/**
 * A database of the test's own, at the clock T, with the media storm, the season's games and
 * one invented player followed with his lines of the season and two media storms of an import,
 * each the day before one of his games, so that it precedes the game (IMP-18).
 */
async function world(): Promise<Database> {
  onTestFinished(installFakeClock(fixedClock(T)));
  const created = await createTestDatabase();
  onTestFinished(created.close);
  // An on-demand pass whose budget lasts until the backup would read it through `getDirectDb()`.
  onTestFinished(serveTestDatabase(created));
  const { db } = created;
  await insertEventType(db);
  await insertLeagueSeason(db, SEASON);
  const player = await insertPlayer(db, { source: 'p01' });
  await insertBoxScores(db, { playerId: player.id, source: 'p01', season: SEASON });
  const request = await insertRequest(db, { playerId: player.id, types: PERIOD });
  const imported = await insertImport(db, { request, covered: PERIOD });
  const played = await db
    .select({ tipOff: games.scheduledStartAt })
    .from(boxScores)
    .innerJoin(games, eq(games.id, boxScores.gameId))
    .where(and(eq(boxScores.playerId, player.id), eq(games.season, SEASON)))
    .orderBy(asc(games.scheduledStartAt));
  for (const game of played.slice(0, STORM_COUNT)) {
    const referenceDateOn = gameDay(toEpochMs(game.tipOff.getTime() - DAY_MS));
    const event = await insertHistoricalEvent(db, {
      playerId: player.id,
      originImportId: imported.id,
      overrides: { referenceDateOn, createdAt: new Date(T) },
    });
    await insertEventSource(db, {
      playerEventId: event.id,
      overrides: { publicationDateOn: referenceDateOn },
    });
  }
  return db;
}

/**
 * The context of the running run of the task `recalculation`, which the first call records
 * (a task has one running run at a time), whose budget ends at `endsAt`.
 */
async function contextOf(db: Database, endsAt: EpochMs): Promise<TaskContext> {
  const [running] = await db
    .select({ id: taskRuns.id })
    .from(taskRuns)
    .where(and(eq(taskRuns.taskKey, 'recalculation'), isNull(taskRuns.finishedAt)));
  const [run] = running
    ? [running]
    : await db
        .insert(taskRuns)
        .values({
          taskKey: 'recalculation',
          trigger: 'scheduled',
          dueAt: new Date(T),
          startedAt: new Date(T),
          passId: PASS,
        })
        .returning({ id: taskRuns.id });
  return {
    db,
    now: T,
    budget: { endsAt },
    passId: PASS,
    cursor: null,
    trigger: 'scheduled',
    runId: run?.id ?? 0,
  };
}

/**
 * An earlier run of the task, finished, so that the ids of the task runs and those of the
 * recalculation jobs no longer coincide on a fresh database: the next run is the second.
 */
async function earlierRun(db: Database): Promise<void> {
  await db.insert(taskRuns).values({
    taskKey: 'recalculation',
    trigger: 'scheduled',
    dueAt: new Date(T),
    startedAt: new Date(T),
    finishedAt: new Date(T),
    result: 'succeeded',
    passId: PASS,
  });
}

/** The recalculation that the owner asks for, recorded as the actions record it. */
async function requested(db: Database): Promise<number> {
  await db.transaction(async (tx) => requestFullRecalculation(tx, 'recalculation'));
  const [job] = await db.select().from(recalculationJobs);
  return job?.id ?? 0;
}

const jobsOf = async (db: Database) =>
  db.select().from(recalculationJobs).orderBy(asc(recalculationJobs.id));

const endsOf = async (db: Database) => {
  const rows = await db
    .select({ params: journalEntries.messageParams })
    .from(journalEntries)
    .where(eq(journalEntries.messageKey, 'profiles_recalculated'))
    .orderBy(asc(journalEntries.id));
  return rows.map(({ params }) => params);
};

/** A reaction that does nothing, to tell the list that carries it from the empty one. */
const spy = vi.fn<RegroupingReactions>();

describe('the recalculation task handler', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('[CL-SEN-16] [SEN-34] [TRV-30] ends the run as succeeded when a chunk drains the job, journaling its end once', async () => {
    const db = await world();
    await requested(db);

    await expect(runRecalculation(await contextOf(db, LATER))).resolves.toStrictEqual({
      kind: 'done',
      result: 'succeeded',
    });

    await expect(jobsOf(db)).resolves.toStrictEqual([]);
    await expect(endsOf(db)).resolves.toStrictEqual([{ cause: 'recalculation', profileCount: 1 }]);
  });

  it("[CL-SEN-16] [SEN-36] [TRV-30] answers more with the runner's own cursor when the budget cuts the job, the job still running, then succeeded at the chunk that ends it", async () => {
    const db = await world();
    await earlierRun(db);
    const jobId = await requested(db);
    const context = await contextOf(db, CUT);
    expect(context.runId).not.toBe(jobId);

    await expect(runRecalculation(context)).resolves.toStrictEqual({
      kind: 'more',
      cursor: String(jobId),
    });
    expect({ jobs: await jobsOf(db), ends: await endsOf(db) }).toMatchObject({
      jobs: [{ id: jobId, status: 'running' }],
      ends: [],
    });

    await expect(runRecalculation(await contextOf(db, LATER))).resolves.toStrictEqual({
      kind: 'done',
      result: 'succeeded',
    });
    expect({ jobs: await jobsOf(db), ends: await endsOf(db) }).toStrictEqual({
      jobs: [],
      ends: [{ cause: 'recalculation', profileCount: 1 }],
    });
  });

  it('[CL-SEN-16] [TRV-30] ends the run as failed when the statistics source is not configured, the job as it was and still due, and the next chunk does the same unit again', async () => {
    const db = await world();
    await requested(db);
    const before = await jobsOf(db);
    vi.mocked(statsSource).mockReturnValueOnce({ ok: false, error: { kind: 'not_configured' } });

    await expect(runRecalculation(await contextOf(db, LATER))).resolves.toStrictEqual({
      kind: 'done',
      result: 'failed',
    });

    await expect(jobsOf(db)).resolves.toStrictEqual(before);
    await expect(nextDueAt(db, T)).resolves.toBe(T);
    await expect(runRecalculation(await contextOf(db, LATER))).resolves.toStrictEqual({
      kind: 'done',
      result: 'succeeded',
    });
    await expect(jobsOf(db)).resolves.toStrictEqual([]);
  });

  it('[CL-SEN-16] [TRV-30] ends the run as succeeded at once when no job is pending, writing nothing', async () => {
    const db = await world();

    await expect(runRecalculation(await contextOf(db, LATER))).resolves.toStrictEqual({
      kind: 'done',
      result: 'succeeded',
    });

    await expect(jobsOf(db)).resolves.toStrictEqual([]);
    await expect(endsOf(db)).resolves.toStrictEqual([]);
    await expect(nextDueAt(db, T)).resolves.toBeNull();
  });

  it('[CL-SUI-16] [TRV-30] gives the regrouping reactions of Lot 2 only while the build serves Lot 2', async () => {
    vi.resetModules();
    vi.stubEnv('EGOSCOPE_LOT', '1');
    const lot1 = await import('./recalculation');
    expect([lot1.regroupingReactions([spy]), lot1.regroupingReactions()]).toStrictEqual([[], []]);

    vi.resetModules();
    vi.stubEnv('EGOSCOPE_LOT', '2');
    const lot2 = await import('./recalculation');
    // The two slots of module map 1.10 are empty until the Lot 2 task fills them.
    expect([lot2.regroupingReactions([spy]), lot2.regroupingReactions()]).toStrictEqual([
      [spy],
      [],
    ]);
  });

  it('[TRV-33] drains a pending job in the pass that an on-demand run starts after the response, and refuses the run while the task is only a placeholder', async () => {
    const db = await world();
    await requested(db);
    const before = await jobsOf(db);
    // A clock that moves on at each read, so that a pass whose chunks never end runs out of
    // its budget and the test fails instead of hanging.
    let reading: number = T;
    onTestFinished(
      installFakeClock({
        now: () => {
          reading += CLOCK_STEP_MS;
          return toEpochMs(reading);
        },
      }),
    );
    scheduled.after.mockClear();
    vi.resetModules();
    vi.stubEnv('EGOSCOPE_FAKES', 'runtime-cache');
    vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_test');
    vi.stubGlobal(PROCESS_FAKE, undefined);
    const { requestRun } = await import('@/lib/scheduler');
    const { PRODUCTION_HANDLERS, registry } = await import('./registry');
    const { notYetImplemented } = await import('./not-yet-implemented');
    const placeholder = registry(1, {
      ...PRODUCTION_HANDLERS,
      recalculation: { run: notYetImplemented },
    });

    await expect(requestRun(db, placeholder, 'recalculation')).resolves.toStrictEqual({
      ok: false,
      error: { kind: 'inactive_task' },
    });
    expect({ after: scheduled.after.mock.calls.length, jobs: await jobsOf(db) }).toStrictEqual({
      after: 0,
      jobs: before,
    });

    // Without the statistics update, due in the same pass, which records jobs of its own.
    const tasks = registry(1, {
      ...PRODUCTION_HANDLERS,
      'statistics-update': { run: notYetImplemented },
    });
    await expect(requestRun(db, tasks, 'recalculation')).resolves.toStrictEqual({
      ok: true,
      deferred: false,
    });
    const task = scheduled.after.mock.calls[0]?.[0];
    await (typeof task === 'function' ? task() : task);

    await expect(jobsOf(db)).resolves.toStrictEqual([]);
    const runs = await db
      .select({ trigger: taskRuns.trigger, result: taskRuns.result })
      .from(taskRuns)
      .where(eq(taskRuns.taskKey, 'recalculation'));
    expect(runs).toStrictEqual([{ trigger: 'on_demand', result: 'succeeded' }]);
  });

  // Lot 2 reactions: the tests of the regrouping reactions that the Lot 2 task adds (module map 1.10).
});
