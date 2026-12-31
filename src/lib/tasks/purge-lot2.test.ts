import { createHash } from 'node:crypto';

import { asc, eq, inArray, isNotNull } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  articles,
  collectionSourceReads,
  createTestDatabase,
  databaseSizeSamples,
  dedupTraces,
  detectionRuns,
  exposureCounts,
  journalEntries,
  parameterOverrides,
  pressSourceDailyCounts,
  taskRuns,
} from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertArticle,
  insertCollectionRun,
  insertDailyCount,
  insertDetectionRun,
  insertExposureCount,
  insertPlayer,
  insertPressSource,
  insertSourceRead,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs, toIsoDate } from '@/lib/time';

import { purgeCollection, purgeDetectionRuns, purgeExposureCounts } from './purge-lot2';

import type { Database } from '@/lib/db';
import type { Lot } from '@/lib/env';
import type { TaskContext } from '@/lib/scheduler';

const PROCESS_FAKE = Symbol.for('egoscope.runtime-cache.process-fake');
const SHARED_STORAGE = Symbol.for('egoscope.backup-storage.fake');
const DAY = 86_400_000;
// Wednesday 2 December 2026, 03:00 UTC: still 1 December, 19:00, in Los Angeles, the owner's
// zone of these tests.
const AT = toEpochMs(Date.UTC(2026, 11, 2, 3));
// The clock of the step tests: a step that read it, not the instant given, would move its bounds.
const LATER_CLOCK = toEpochMs(AT + 10 * DAY);
const daysBefore = (days: number) => new Date(AT - days * DAY);
const RETENTION_DAYS = 30;
const ZONE = 'America/Los_Angeles';
const PASS = '00000000-0000-4000-8000-000000000004';
const EXCERPT = 'The guard scored 41 points in a road win.';
// 90 days before the owner's today, 1 December: that day is kept, the day before is not.
const DAY_PAST_TERM = toIsoDate('2026-09-01');
const OLDEST_KEPT_DAY = toIsoDate('2026-09-02');
// A trace expires 180 days after the deletion of its article.
const TRACE_AGES = [183, 182, 181, 179];

/** The trace seeded for an article deleted `deletedDays` days before the purge. */
const oldTrace = (deletedDays: number) => ({
  firstCollectedAt: daysBefore(deletedDays + 20),
  deletedAt: daysBefore(deletedDays),
});
/** The trace that the purge leaves of an article collected `days` days before it. */
const newTrace = (days: number) => ({
  firstCollectedAt: daysBefore(days),
  deletedAt: new Date(AT),
});

// What `seedLot2` writes, then what each step of Lot 2 leaves of it.
const SEEDED = {
  articleClocks: [daysBefore(31), daysBefore(30), daysBefore(29)],
  excerpts: [EXCERPT],
  traces: TRACE_AGES.map((days) => oldTrace(days)),
  reads: [daysBefore(31), daysBefore(29)],
  dailyCounts: [DAY_PAST_TERM, OLDEST_KEPT_DAY],
  exposureDays: [DAY_PAST_TERM, OLDEST_KEPT_DAY],
  detectionRunStarts: [daysBefore(31), daysBefore(29)],
};
const COLLECTION_PURGED = {
  articleClocks: [daysBefore(29)],
  excerpts: [null],
  traces: [oldTrace(179), newTrace(31), newTrace(30)],
  reads: [daysBefore(29)],
  dailyCounts: [OLDEST_KEPT_DAY],
};
const EXPOSURE_PURGED = { exposureDays: [OLDEST_KEPT_DAY] };
const RUNS_PURGED = { detectionRunStarts: [daysBefore(29)] };
const PURGED = { ...SEEDED, ...COLLECTION_PURGED, ...EXPOSURE_PURGED, ...RUNS_PURGED };

const PRESS_PARAMS = { articleCount: 2, excerptCount: 1, traceCount: 3 };
const NO_FIGURES = { articleCount: 0, excerptCount: 0, traceCount: 0 };

/** A step of a list of its own, which proves the gate. */
const noStep = vi.fn<() => Promise<number>>();
/** The answer of a chunk that leaves the step `step` to run, `deleted` being the sum so far. */
const more = (step: number, deleted: number) => ({
  kind: 'more',
  cursor: JSON.stringify({ step, deleted }),
});

/** A pass of the scheduler over the purge of a build of `lot`, on fresh modules and fakes. */
async function load(lot: Lot) {
  vi.resetModules();
  vi.stubEnv('EGOSCOPE_FAKES', 'runtime-cache,backup-storage');
  vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_test');
  vi.stubEnv('EGOSCOPE_LOT', String(lot));
  vi.stubGlobal(PROCESS_FAKE, undefined);
  vi.stubGlobal(SHARED_STORAGE, undefined);
  const { execute } = await import('@/lib/scheduler');
  const { registry } = await import('./registry');
  const { purge: purgeChunk } = await import('./purge');
  const tasks = registry(lot).filter(({ key }) => key === 'purge');
  return { execute, tasks, purgeChunk };
}

describe('the Lot 2 steps of the data purge', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(installFakeClock(fixedClock(AT)));
    await db.insert(parameterOverrides).values([
      { parameterKey: 'journal.retentionDays', value: RETENTION_DAYS },
      { parameterKey: 'display.timeZone', value: ZONE },
    ]);
    return database.close;
  }, DATABASE_TEST_TIMEOUT_MS);

  /** A started run of the purge, which its entries name. */
  async function purgeRunId(): Promise<number> {
    const [run] = await db
      .insert(taskRuns)
      .values({
        taskKey: 'purge',
        trigger: 'scheduled',
        dueAt: new Date(AT),
        startedAt: new Date(AT),
        passId: PASS,
      })
      .returning({ id: taskRuns.id });
    return run?.id ?? 0;
  }

  /** The context of the chunk of the run `runId` that resumes at `cursor`. */
  const chunkContext = (cursor: string | null, runId: number): TaskContext => ({
    db,
    now: AT,
    budget: { endsAt: toEpochMs(AT + DAY) },
    passId: PASS,
    cursor,
    trigger: 'scheduled',
    runId,
  });

  /** Runs `step` in its own transaction, at `AT`, under a clock ten days later. */
  async function runStep(step: typeof purgeCollection, taskRunId: number): Promise<number> {
    onTestFinished(installFakeClock(fixedClock(LATER_CLOCK)));
    return db.transaction(async (tx) =>
      step(tx, { now: AT, retentionDays: RETENTION_DAYS, timeZone: ZONE, taskRunId }),
    );
  }

  /** Rows of each step's area, some past their term and some kept, all dated from `AT`. */
  async function seedLot2(): Promise<void> {
    const source = await insertPressSource(db);
    const other = await insertPressSource(db);
    for (const days of [31, 30, 29]) {
      await insertArticle(db, {
        pressSourceId: source.id,
        overrides: {
          processingStatus: 'not_relevant',
          notRelevantReasons: ['below_threshold'],
          retentionClockStartedAt: daysBefore(days),
          firstCollectedAt: daysBefore(days),
          retainedPublishedAt: daysBefore(days + 1),
        },
      });
    }
    await insertArticle(db, {
      pressSourceId: source.id,
      overrides: {
        processingStatus: 'attached',
        excerpt: EXCERPT,
        firstCollectedAt: daysBefore(31),
        retainedPublishedAt: daysBefore(32),
      },
    });
    await db.insert(dedupTraces).values(
      TRACE_AGES.map((days) => ({
        linkSha256: new Uint8Array(
          createHash('sha256')
            .update(`trace-${String(days)}`)
            .digest(),
        ),
        firstCollectedAt: oldTrace(days).firstCollectedAt,
        articleDeletedAt: oldTrace(days).deletedAt,
      })),
    );
    const collection = await insertCollectionRun(db, {
      overrides: {
        dueAt: daysBefore(31),
        startedAt: daysBefore(31),
        finishedAt: daysBefore(29),
      },
    });
    // One read of a source per run: the second read is of the other source.
    for (const [pressSourceId, days] of [
      [source.id, 31],
      [other.id, 29],
    ] as const) {
      await insertSourceRead(db, {
        taskRunId: collection.id,
        pressSourceId,
        overrides: { readAt: daysBefore(days) },
      });
    }
    for (const collectedOn of [DAY_PAST_TERM, OLDEST_KEPT_DAY]) {
      await insertDailyCount(db, { pressSourceId: source.id, collectedOn });
    }
    const player = await insertPlayer(db);
    for (const countedOn of [DAY_PAST_TERM, OLDEST_KEPT_DAY]) {
      await insertExposureCount(db, { playerId: player.id, countedOn });
    }
    for (const days of [31, 29]) {
      const run = await insertCollectionRun(db, {
        overrides: {
          taskKey: 'detection',
          dueAt: daysBefore(days),
          startedAt: daysBefore(days),
          finishedAt: daysBefore(29),
        },
      });
      await insertDetectionRun(db, { taskRunId: run.id });
    }
  }

  /** What remains of the rows of `seedLot2`, area by area. */
  async function keptLot2() {
    const clocks = await db
      .select({ at: articles.retentionClockStartedAt })
      .from(articles)
      .where(isNotNull(articles.retentionClockStartedAt))
      .orderBy(asc(articles.retentionClockStartedAt));
    const attached = await db
      .select({ excerpt: articles.excerpt })
      .from(articles)
      .where(eq(articles.processingStatus, 'attached'));
    const traces = await db
      .select({
        firstCollectedAt: dedupTraces.firstCollectedAt,
        deletedAt: dedupTraces.articleDeletedAt,
      })
      .from(dedupTraces)
      .orderBy(asc(dedupTraces.firstCollectedAt));
    const reads = await db
      .select({ at: collectionSourceReads.readAt })
      .from(collectionSourceReads)
      .orderBy(asc(collectionSourceReads.readAt));
    const dailyCounts = await db
      .select({ day: pressSourceDailyCounts.collectedOn })
      .from(pressSourceDailyCounts)
      .orderBy(asc(pressSourceDailyCounts.collectedOn));
    const exposureDays = await db
      .select({ day: exposureCounts.countedOn })
      .from(exposureCounts)
      .orderBy(asc(exposureCounts.countedOn));
    const runs = await db
      .select({ at: taskRuns.startedAt })
      .from(detectionRuns)
      .innerJoin(taskRuns, eq(detectionRuns.taskRunId, taskRuns.id))
      .orderBy(asc(taskRuns.startedAt));
    return {
      articleClocks: clocks.map(({ at }) => at),
      excerpts: attached.map(({ excerpt }) => excerpt),
      traces,
      reads: reads.map(({ at }) => at),
      dailyCounts: dailyCounts.map(({ day }) => day),
      exposureDays: exposureDays.map(({ day }) => day),
      detectionRunStarts: runs.map(({ at }) => at),
    };
  }

  /** The entries of the two kinds that a purge writes, oldest first. */
  const entries = async () =>
    db
      .select({
        messageKey: journalEntries.messageKey,
        taskRunId: journalEntries.taskRunId,
        params: journalEntries.messageParams,
      })
      .from(journalEntries)
      .where(inArray(journalEntries.messageKey, ['press_articles_purged', 'data_purged']))
      .orderBy(asc(journalEntries.id));

  const purgeResults = async () =>
    db
      .select({ id: taskRuns.id, result: taskRuns.result })
      .from(taskRuns)
      .where(eq(taskRuns.taskKey, 'purge'));

  it('[COL-39] [CL-COL-12] purges the collection at the instant of the purge, journals its three figures in the run and gives all that it removed', async () => {
    await seedLot2();
    const runId = await purgeRunId();

    await expect(runStep(purgeCollection, runId)).resolves.toBe(8);

    expect(await entries()).toStrictEqual([
      { messageKey: 'press_articles_purged', taskRunId: runId, params: PRESS_PARAMS },
    ]);
    expect(await keptLot2()).toStrictEqual({ ...SEEDED, ...COLLECTION_PURGED });
  });

  it('[COL-39] journals a pass that had nothing to remove, with three zeros', async () => {
    const runId = await purgeRunId();

    await expect(runStep(purgeCollection, runId)).resolves.toBe(0);

    expect(await entries()).toStrictEqual([
      { messageKey: 'press_articles_purged', taskRunId: runId, params: NO_FIGURES },
    ]);
  });

  it('[CL-JOU-19] [CL-TRV-16] purges the exposure counts from the owner’s day of the instant of the purge', async () => {
    await seedLot2();

    await expect(runStep(purgeExposureCounts, await purgeRunId())).resolves.toBe(1);

    expect(await keptLot2()).toStrictEqual({ ...SEEDED, ...EXPOSURE_PURGED });
  });

  it('[DET-55] [TRV-48] purges the detection journal of the runs started before the retention', async () => {
    await seedLot2();

    await expect(runStep(purgeDetectionRuns, await purgeRunId())).resolves.toBe(1);

    expect(await keptLot2()).toStrictEqual({ ...SEEDED, ...RUNS_PURGED });
  });

  it('[H-12] gives the Lot 2 steps of the purge only while the build serves Lot 2, in their order', async () => {
    vi.resetModules();
    vi.stubEnv('EGOSCOPE_LOT', '1');
    const lot1 = await import('./purge-lot2');
    expect([lot1.lot2PurgeSteps([noStep]), lot1.lot2PurgeSteps()]).toStrictEqual([[], []]);

    vi.resetModules();
    vi.stubEnv('EGOSCOPE_LOT', '2');
    const lot2 = await import('./purge-lot2');
    expect([lot2.lot2PurgeSteps([noStep]), lot2.lot2PurgeSteps()]).toStrictEqual([
      [noStep],
      [lot2.purgeCollection, lot2.purgeExposureCounts, lot2.purgeDetectionRuns],
    ]);
  });

  it('[H-12] reads the gate of Lot 2 when a chunk runs, not when the purge loads', async () => {
    let isServingLot2 = false;
    vi.doMock(import('@/lib/navigation'), async (importOriginal) => ({
      ...(await importOriginal()),
      isLotActive: () => isServingLot2,
    }));
    onTestFinished(() => {
      vi.doUnmock(import('@/lib/navigation'));
    });
    const { purgeChunk } = await load(1);
    const runId = await purgeRunId();
    isServingLot2 = true;

    await expect(purgeChunk(chunkContext('{"step":12,"deleted":0}', runId))).resolves.toStrictEqual(
      {
        kind: 'more',
        cursor: '{"step":13,"deleted":0}',
      },
    );
  });

  it('[COL-39] [CL-COL-12] [TRV-48] [CL-TRV-32] purges every Lot 2 area in a pass of a Lot 2 build, journals the press purge and adds its counts to data_purged', async () => {
    const { execute, tasks } = await load(2);
    await seedLot2();

    await execute(db, tasks);

    const runs = await purgeResults();
    const runId = runs[0]?.id;
    expect(runs).toStrictEqual([{ id: runId, result: 'succeeded' }]);
    expect(await entries()).toStrictEqual([
      { messageKey: 'press_articles_purged', taskRunId: runId, params: PRESS_PARAMS },
      // The 8 of the collection, one exposure count and one detection run.
      { messageKey: 'data_purged', taskRunId: runId, params: { count: 10 } },
    ]);
    expect(await keptLot2()).toStrictEqual(PURGED);
  });

  it('[COL-39] [CL-TRV-32] journals the press purge of a Lot 2 pass that deleted nothing, and no data_purged entry', async () => {
    const { execute, tasks } = await load(2);

    await execute(db, tasks);

    const runs = await purgeResults();
    const runId = runs[0]?.id;
    expect(runs).toStrictEqual([{ id: runId, result: 'succeeded' }]);
    expect(await entries()).toStrictEqual([
      { messageKey: 'press_articles_purged', taskRunId: runId, params: NO_FIGURES },
    ]);
  });

  it('[H-12] [TRV-48] runs no Lot 2 step, and gains no chunk, in a pass of a Lot 1 build', async () => {
    const { execute, tasks, purgeChunk } = await load(1);
    await seedLot2();

    await execute(db, tasks);

    const runs = await purgeResults();
    const runId = runs[0]?.id ?? 0;
    expect(runs).toStrictEqual([{ id: runId, result: 'succeeded' }]);
    expect(await entries()).toStrictEqual([]);
    expect(await keptLot2()).toStrictEqual(SEEDED);
    await expect(purgeChunk(chunkContext('{"step":13,"deleted":0}', runId))).rejects.toThrow(
      'The purge has no step 13 to resume from.',
    );
  });

  it('[TRV-30] resumes at each Lot 2 step, with what the earlier steps deleted, and fails on a step it does not have', async () => {
    const { purgeChunk } = await load(2);
    await seedLot2();
    const runId = await purgeRunId();
    const resume = async (cursor: string) => purgeChunk(chunkContext(cursor, runId));
    const pressEntry = {
      messageKey: 'press_articles_purged',
      taskRunId: runId,
      params: PRESS_PARAMS,
    };

    const first = { chunk: await resume('{"step":12,"deleted":1}'), entries: await entries() };
    const later = [
      await resume('{"step":13,"deleted":9}'),
      await resume('{"step":14,"deleted":10}'),
      await resume('{"step":15,"deleted":11}'),
    ];

    expect(first).toStrictEqual({ chunk: more(13, 9), entries: [pressEntry] });
    expect(later).toStrictEqual([
      more(14, 10),
      more(15, 11),
      { kind: 'done', result: 'succeeded' },
    ]);
    const samples = await db
      .select({ day: databaseSizeSamples.sampledOn })
      .from(databaseSizeSamples);
    expect({ entries: await entries(), samples }).toStrictEqual({
      entries: [pressEntry, { messageKey: 'data_purged', taskRunId: runId, params: { count: 11 } }],
      samples: [{ day: '2026-12-01' }],
    });
    await expect(resume('{"step":16,"deleted":0}')).rejects.toThrow(
      'The purge has no step 16 to resume from.',
    );
  });
});
