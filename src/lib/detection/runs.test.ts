import { eq } from 'drizzle-orm';
import { describe, expect, it, onTestFinished } from 'vitest';

import { createTestDatabase, detectionRuns, taskRuns } from '@/lib/db';
import { DATABASE_TEST_TIMEOUT_MS, insertCollectionRun, insertDetectionRun } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { addRunCounters, purgeExpiredRuns, runs } from './runs';

import type { DetectionCounters } from './runs';
import type { Database } from '@/lib/db';
import type { EpochMs } from '@/lib/time';

const NOW = toEpochMs(Date.UTC(2026, 10, 24, 9, 30));
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const RETENTION_DAYS = 30;
const STARTED = toEpochMs(Date.UTC(2026, 10, 20, 2));

const NO_COUNT: DetectionCounters = {
  articlesReceived: 0,
  articlesNotPrefilteredIn: 0,
  articlesClassified: 0,
  articlesClassifiedWithoutFact: 0,
  articlesFailed: 0,
  articlesStillQueued: 0,
  factsAttachedToExistingEvent: 0,
  factsBelowThreshold: 0,
  factsBelowCoverageThreshold: 0,
  factsOld: 0,
  factsAlreadyReportedByBacktest: 0,
  proposalsSubmitted: 0,
  occurrencesAdded: 0,
  descriptionsReplaced: 0,
  eventsCreated: 0,
  quotaCallsUsed: 0,
  quotaCallsLeft: null,
};

// A first chunk that gives each counter a value of its own, and a second one that adds more.
const FIRST_CHUNK: DetectionCounters = {
  articlesReceived: 1,
  articlesNotPrefilteredIn: 2,
  articlesClassified: 3,
  articlesClassifiedWithoutFact: 4,
  articlesFailed: 5,
  articlesStillQueued: 6,
  factsAttachedToExistingEvent: 7,
  factsBelowThreshold: 8,
  factsBelowCoverageThreshold: 9,
  factsOld: 10,
  factsAlreadyReportedByBacktest: 11,
  proposalsSubmitted: 12,
  occurrencesAdded: 13,
  descriptionsReplaced: 14,
  eventsCreated: 15,
  quotaCallsUsed: 16,
  quotaCallsLeft: 400,
};
const SECOND_CHUNK: DetectionCounters = {
  articlesReceived: 100,
  articlesNotPrefilteredIn: 200,
  articlesClassified: 300,
  articlesClassifiedWithoutFact: 400,
  articlesFailed: 500,
  articlesStillQueued: 600,
  factsAttachedToExistingEvent: 700,
  factsBelowThreshold: 800,
  factsBelowCoverageThreshold: 900,
  factsOld: 1000,
  factsAlreadyReportedByBacktest: 1100,
  proposalsSubmitted: 1200,
  occurrencesAdded: 1300,
  descriptionsReplaced: 1400,
  eventsCreated: 1500,
  quotaCallsUsed: 1600,
  quotaCallsLeft: 380,
};

/** A database of its own, closed when the test ends, at a fixed instant. */
async function database(): Promise<Database> {
  onTestFinished(installFakeClock(fixedClock(NOW)));
  const opened = await createTestDatabase();
  onTestFinished(opened.close);
  return opened.db;
}

/** A finished run of the task that started at `startedAt`, with the id of its task run. */
async function runStartedAt(
  db: Database,
  startedAt: EpochMs,
  taskKey: 'detection' | 'classification-resume' = 'detection',
): Promise<number> {
  const run = await insertCollectionRun(db, {
    overrides: { taskKey, startedAt: new Date(startedAt) },
  });
  return run.id;
}

/** A resumption of the run `parentRunId`: a new run of the same task chained to it, started at `startedAt`. */
async function chainedTo(db: Database, parentRunId: number, startedAt: EpochMs): Promise<number> {
  const run = await insertCollectionRun(db, {
    overrides: { taskKey: 'detection', startedAt: new Date(startedAt), parentRunId },
  });
  return run.id;
}

/** The entries of the journal of every period, as the screen lists them. */
async function journal(db: Database) {
  const entries = await runs(db);
  return entries.map(({ taskRunId, startedAt, counters }) => ({
    taskRunId,
    startedAt,
    counters,
  }));
}

describe('the detection journal', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[DET-55] creates the entry of a run with the counters of its first chunk and none for the rest', async () => {
    const db = await database();
    const taskRunId = await runStartedAt(db, STARTED);

    await addRunCounters(db, taskRunId, {
      articlesReceived: 12,
      eventsCreated: 2,
      quotaCallsUsed: 9,
    });

    expect(await journal(db)).toStrictEqual([
      {
        taskRunId,
        startedAt: STARTED,
        counters: { ...NO_COUNT, articlesReceived: 12, eventsCreated: 2, quotaCallsUsed: 9 },
      },
    ]);
  });

  it('[DET-55] [CL-DET-25] adds the chunks of a run to its entry, counter by counter, the articles still waiting and the calls left being the last chunk’s', async () => {
    const db = await database();
    const taskRunId = await runStartedAt(db, STARTED);

    await addRunCounters(db, taskRunId, FIRST_CHUNK);
    await addRunCounters(db, taskRunId, SECOND_CHUNK);

    expect(await journal(db)).toStrictEqual([
      {
        taskRunId,
        startedAt: STARTED,
        counters: {
          articlesReceived: 101,
          articlesNotPrefilteredIn: 202,
          articlesClassified: 303,
          articlesClassifiedWithoutFact: 404,
          articlesFailed: 505,
          articlesStillQueued: 600,
          factsAttachedToExistingEvent: 707,
          factsBelowThreshold: 808,
          factsBelowCoverageThreshold: 909,
          factsOld: 1010,
          factsAlreadyReportedByBacktest: 1111,
          proposalsSubmitted: 1212,
          occurrencesAdded: 1313,
          descriptionsReplaced: 1414,
          eventsCreated: 1515,
          quotaCallsUsed: 1616,
          quotaCallsLeft: 380,
        },
      },
    ]);
  });

  it('[DET-55] [CL-DET-25] adds the chunks of runs chained by their parent to the entry of the first run of the chain', async () => {
    const db = await database();
    const first = await runStartedAt(db, STARTED);
    const second = await chainedTo(db, first, toEpochMs(STARTED + HOUR_MS));
    const third = await chainedTo(db, second, toEpochMs(STARTED + 2 * HOUR_MS));
    const other = await runStartedAt(db, toEpochMs(STARTED + DAY_MS));

    await addRunCounters(db, first, { articlesReceived: 1, articlesStillQueued: 40 });
    await addRunCounters(db, second, { articlesReceived: 10, articlesStillQueued: 25 });
    await addRunCounters(db, third, { articlesReceived: 100 });
    await addRunCounters(db, other, { articlesReceived: 7, articlesStillQueued: 3 });

    const entries = await runs(db);
    expect(
      entries.map(({ taskRunId, startedAt, counters }) => [
        taskRunId,
        startedAt,
        counters.articlesReceived,
        counters.articlesStillQueued,
      ]),
    ).toStrictEqual([
      [other, toEpochMs(STARTED + DAY_MS), 7, 3],
      [first, STARTED, 111, 25],
    ]);
  });

  it('[DET-55] [CL-DET-25] gives a detection run chained after a collection run an entry of its own', async () => {
    const db = await database();
    const collection = await insertCollectionRun(db, {
      overrides: { taskKey: 'news-collection', startedAt: new Date(STARTED) },
    });
    const detection = await insertCollectionRun(db, {
      overrides: {
        taskKey: 'detection',
        startedAt: new Date(STARTED + HOUR_MS),
        parentRunId: collection.id,
      },
    });

    await addRunCounters(db, detection.id, { articlesReceived: 3 });

    const entries = await runs(db);
    expect(
      entries.map(({ taskRunId, taskKey, startedAt, counters }) => [
        taskRunId,
        taskKey,
        startedAt,
        counters.articlesReceived,
      ]),
    ).toStrictEqual([[detection.id, 'detection', toEpochMs(STARTED + HOUR_MS), 3]]);
  });

  it('[DET-55] [CL-DET-25] adds the chunks of the chain that the scheduler builds, collection then detection then its resumptions, to the entry of the detection run alone', async () => {
    const db = await database();
    const collection = await insertCollectionRun(db, {
      overrides: { taskKey: 'news-collection', startedAt: new Date(STARTED) },
    });
    const detection = await insertCollectionRun(db, {
      overrides: {
        taskKey: 'detection',
        startedAt: new Date(STARTED + HOUR_MS),
        parentRunId: collection.id,
      },
    });
    const firstResumption = await chainedTo(db, detection.id, toEpochMs(STARTED + 2 * HOUR_MS));
    const secondResumption = await chainedTo(db, firstResumption, toEpochMs(STARTED + 3 * HOUR_MS));

    await addRunCounters(db, detection.id, { articlesReceived: 1, articlesStillQueued: 40 });
    await addRunCounters(db, firstResumption, { articlesReceived: 10, articlesStillQueued: 25 });
    await Promise.all([
      addRunCounters(db, secondResumption, { articlesReceived: 100 }),
      addRunCounters(db, secondResumption, { articlesReceived: 1000 }),
    ]);

    const entries = await runs(db);
    expect(
      entries.map(({ taskRunId, taskKey, startedAt, counters }) => [
        taskRunId,
        taskKey,
        startedAt,
        counters.articlesReceived,
        counters.articlesStillQueued,
      ]),
    ).toStrictEqual([[detection.id, 'detection', toEpochMs(STARTED + HOUR_MS), 1111, 25]]);
  });

  it('[DET-55] [CL-DET-25] gives a resumption of another task an entry of its own', async () => {
    const db = await database();
    const detection = await runStartedAt(db, STARTED);
    const { id: resume } = await insertCollectionRun(db, {
      overrides: {
        taskKey: 'classification-resume',
        startedAt: new Date(STARTED + HOUR_MS),
        parentRunId: detection,
      },
    });

    await addRunCounters(db, detection, { articlesReceived: 1 });
    await addRunCounters(db, resume, { articlesReceived: 20 });

    const entries = await runs(db);
    expect(
      entries.map(({ taskRunId, taskKey, counters }) => [
        taskRunId,
        taskKey,
        counters.articlesReceived,
      ]),
    ).toStrictEqual([
      [resume, 'classification-resume', 20],
      [detection, 'detection', 1],
    ]);
  });

  it('[DET-55] [CL-DET-25] keeps the articles still waiting of an earlier chunk when a later one reports none', async () => {
    const db = await database();
    const taskRunId = await runStartedAt(db, STARTED);

    await addRunCounters(db, taskRunId, { articlesStillQueued: 40 });
    await addRunCounters(db, taskRunId, { articlesReceived: 5 });

    const [entry] = await runs(db);
    expect(entry?.counters.articlesStillQueued).toBe(40);
  });

  it('[DET-55] [CL-DET-25] makes a run whose parent was deleted the first of its chain', async () => {
    const db = await database();
    const parent = await runStartedAt(db, STARTED);
    const child = await chainedTo(db, parent, toEpochMs(STARTED + HOUR_MS));
    await db.delete(taskRuns).where(eq(taskRuns.id, parent));

    await addRunCounters(db, child, { articlesReceived: 4 });

    expect(await journal(db)).toStrictEqual([
      {
        taskRunId: child,
        startedAt: toEpochMs(STARTED + HOUR_MS),
        counters: { ...NO_COUNT, articlesReceived: 4 },
      },
    ]);
  });

  it('[DET-55] [CL-DET-25] keeps the calls left that an earlier chunk reported when a later one gives none', async () => {
    const db = await database();
    const taskRunId = await runStartedAt(db, STARTED);

    await addRunCounters(db, taskRunId, { quotaCallsUsed: 4, quotaCallsLeft: 250 });
    await addRunCounters(db, taskRunId, { quotaCallsUsed: 3 });

    const [entry] = await runs(db);
    expect(entry?.counters.quotaCallsUsed).toBe(7);
    expect(entry?.counters.quotaCallsLeft).toBe(250);
  });

  it('[DET-55] keeps the entry of each run apart, and writes one entry for each run', async () => {
    const db = await database();
    const first = await runStartedAt(db, STARTED);
    const second = await runStartedAt(db, toEpochMs(STARTED + HOUR_MS), 'classification-resume');

    await addRunCounters(db, first, { articlesReceived: 5 });
    await addRunCounters(db, second, { articlesClassified: 8 });
    await addRunCounters(db, first, { articlesReceived: 1 });

    const rows = await db.select().from(detectionRuns).orderBy(detectionRuns.taskRunId);
    expect(
      rows.map(({ taskRunId, articlesReceived, articlesClassified }) => [
        taskRunId,
        articlesReceived,
        articlesClassified,
      ]),
    ).toStrictEqual([
      [first, 6, 0],
      [second, 0, 8],
    ]);
  });

  it('[DET-55] works inside a transaction as well as on the database', async () => {
    const db = await database();
    const taskRunId = await runStartedAt(db, STARTED);

    await db.transaction(async (tx) => {
      await addRunCounters(tx, taskRunId, { factsOld: 2 });
    });

    const [entry] = await journal(db);
    expect(entry?.counters.factsOld).toBe(2);
  });

  it('[DET-55] lists the entries newest first, a tie going to the entry written last, with the task of each', async () => {
    const db = await database();
    const early = await runStartedAt(db, STARTED);
    const resume = await runStartedAt(db, toEpochMs(STARTED + DAY_MS), 'classification-resume');
    const tiedFirst = await runStartedAt(db, toEpochMs(STARTED + 2 * DAY_MS));
    const tiedSecond = await runStartedAt(
      db,
      toEpochMs(STARTED + 2 * DAY_MS),
      'classification-resume',
    );
    for (const taskRunId of [early, tiedFirst, resume, tiedSecond]) {
      await insertDetectionRun(db, { taskRunId });
    }

    const listed = await runs(db);

    expect(listed.map(({ taskRunId, taskKey }) => [taskRunId, taskKey])).toStrictEqual([
      [tiedSecond, 'classification-resume'],
      [tiedFirst, 'detection'],
      [resume, 'classification-resume'],
      [early, 'detection'],
    ]);
    expect(listed.map(({ id }) => id)).toStrictEqual([4, 2, 3, 1]);
  });

  it('[DET-55] lists the entries of the runs started in a period, its start included and its end excluded', async () => {
    const db = await database();
    const offsets = [-HOUR_MS, 0, HOUR_MS, 2 * HOUR_MS];
    const ids: number[] = [];
    for (const offset of offsets) {
      const taskRunId = await runStartedAt(db, toEpochMs(STARTED + offset));
      await insertDetectionRun(db, { taskRunId });
      ids.push(taskRunId);
    }

    const listed = await runs(db, {
      period: { from: STARTED, to: toEpochMs(STARTED + 2 * HOUR_MS) },
    });

    expect(listed.map(({ taskRunId }) => taskRunId)).toStrictEqual([ids[2], ids[1]]);
  });

  it('[DET-55] leaves out the entry of a run that has not started', async () => {
    const db = await database();
    const started = await runStartedAt(db, STARTED);
    await insertDetectionRun(db, { taskRunId: started });
    const [waiting] = await db
      .insert(taskRuns)
      .values({
        taskKey: 'classification-resume',
        trigger: 'on_demand',
        dueAt: new Date(NOW),
      })
      .returning({ id: taskRuns.id });
    await insertDetectionRun(db, { taskRunId: waiting?.id ?? 0 });

    const listed = await runs(db);
    expect(listed.map(({ taskRunId }) => taskRunId)).toStrictEqual([started]);
  });
});

describe('the purge of the detection journal', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[DET-55] deletes the entries of the runs started more than the retention ago and keeps the others, counting those it deletes', async () => {
    const db = await database();
    const cutoff = toEpochMs(NOW - RETENTION_DAYS * DAY_MS);
    const expiredLong = await runStartedAt(db, toEpochMs(cutoff - DAY_MS));
    const expiredBy1ms = await runStartedAt(db, toEpochMs(cutoff - 1));
    const atCutoff = await runStartedAt(db, cutoff);
    const recent = await runStartedAt(db, toEpochMs(NOW - HOUR_MS));
    for (const taskRunId of [expiredLong, expiredBy1ms, atCutoff, recent]) {
      await insertDetectionRun(db, { taskRunId });
    }

    const deleted = await db.transaction(async (tx) =>
      purgeExpiredRuns(tx, { now: NOW, retentionDays: RETENTION_DAYS }),
    );

    expect(deleted).toBe(2);
    const listed = await runs(db);
    expect(listed.map(({ taskRunId }) => taskRunId)).toStrictEqual([recent, atCutoff]);
    const kept = await db
      .select({ id: taskRuns.id })
      .from(taskRuns)
      .where(eq(taskRuns.id, expiredLong));
    expect(kept).toHaveLength(1);
  });

  it('[DET-55] reads the retention it is given', async () => {
    const db = await database();
    const run = await runStartedAt(db, toEpochMs(NOW - 5 * DAY_MS));
    await insertDetectionRun(db, { taskRunId: run });

    const kept = await db.transaction(async (tx) =>
      purgeExpiredRuns(tx, { now: NOW, retentionDays: 6 }),
    );
    const removed = await db.transaction(async (tx) =>
      purgeExpiredRuns(tx, { now: NOW, retentionDays: 4 }),
    );

    expect([kept, removed]).toStrictEqual([0, 1]);
  });
});
