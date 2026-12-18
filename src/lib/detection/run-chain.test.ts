import { eq } from 'drizzle-orm';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase, taskRuns } from '@/lib/db';
import { DATABASE_TEST_TIMEOUT_MS, insertCollectionRun } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { addRunCounters, runs } from './runs';

import type { Database } from '@/lib/db';
import type { EpochMs } from '@/lib/time';

const PROCESS_FAKE = Symbol.for('egoscope.runtime-cache.process-fake');
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const STARTED = toEpochMs(Date.UTC(2026, 10, 20, 2));
const MINUTE_MS = 60_000;
const NOW = toEpochMs(STARTED + 10 * DAY_MS);
// A pass long after the cut: the cut run is stale, and the scheduler resumes it.
const PASS_AT = toEpochMs(STARTED + 19 * HOUR_MS);
const PASS = '00000000-0000-4000-8000-0000000000a1';
const NEXT_PASS = '00000000-0000-4000-8000-0000000000a2';
// The two tasks whose runs have an entry, each with the other as the task that can come between.
const TASKS = [
  { task: 'detection', other: 'classification-resume' },
  { task: 'classification-resume', other: 'detection' },
] as const;

type RunRow = typeof taskRuns.$inferSelect;
type RunOverrides = Partial<typeof taskRuns.$inferInsert>;

/** An instant, in hours after `STARTED`. */
const hoursAfter = (hours: number): EpochMs => toEpochMs(STARTED + hours * HOUR_MS);

/** A database of its own, closed when the test ends, at a fixed instant. */
async function database(): Promise<Database> {
  onTestFinished(installFakeClock(fixedClock(NOW)));
  const opened = await createTestDatabase();
  onTestFinished(opened.close);
  return opened.db;
}

type RunSpec = Readonly<{ task: RunRow['taskKey']; at: EpochMs }> & RunOverrides;

/** A run of `task` that started at `at`, in `PASS`, finished unless `overrides` says otherwise. */
async function runAt(db: Database, { task, at, ...overrides }: RunSpec): Promise<RunRow> {
  return insertCollectionRun(db, {
    overrides: { taskKey: task, startedAt: new Date(at), passId: PASS, ...overrides },
  });
}

/** A run that the system cut off, which the scheduler resumes. */
async function cutAt(db: Database, spec: RunSpec): Promise<RunRow> {
  return runAt(db, { ...spec, result: 'interrupted' });
}

/** The resumption that the scheduler writes of `cut`: its task, its pass and its parent run. */
async function resumptionOf(
  db: Database,
  cut: RunRow,
  spec: Readonly<{ at: EpochMs }> & RunOverrides,
): Promise<RunRow> {
  return runAt(db, {
    task: cut.taskKey,
    passId: cut.passId,
    parentRunId: cut.parentRunId,
    ...spec,
  });
}

/** The entries of the journal, newest first: the run, its task and the two counters that the chunks give. */
async function entriesOf(db: Database) {
  const entries = await runs(db);
  return entries.map(({ taskRunId, taskKey, counters }) => [
    taskRunId,
    taskKey,
    counters.articlesReceived,
    counters.articlesStillQueued,
  ]);
}

describe('the chain of resumptions of a run', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it.each(TASKS)(
    '[DET-55] [CL-DET-25] adds the chunks of a $task run and of its resumptions to the entry of the first run, whatever runs of the other task or of earlier days lie between',
    async ({ task, other }) => {
      const db = await database();
      const earlier = await runAt(db, { task, at: hoursAfter(-24), passId: NEXT_PASS });
      const cut = await cutAt(db, { task, at: hoursAfter(0) });
      const resumed = await resumptionOf(db, cut, { at: hoursAfter(1), result: 'interrupted' });
      await runAt(db, { task: other, at: hoursAfter(1.5) });
      const last = await resumptionOf(db, resumed, { at: hoursAfter(2) });
      const later = await runAt(db, { task, at: hoursAfter(24), passId: NEXT_PASS });

      await addRunCounters(db, earlier.id, { articlesReceived: 5 });
      await addRunCounters(db, cut.id, { articlesReceived: 1, articlesStillQueued: 40 });
      await addRunCounters(db, resumed.id, { articlesReceived: 10, articlesStillQueued: 25 });
      await addRunCounters(db, last.id, { articlesReceived: 100 });
      await addRunCounters(db, later.id, { articlesReceived: 7, articlesStillQueued: 3 });

      expect(await entriesOf(db)).toStrictEqual([
        [later.id, task, 7, 3],
        [cut.id, task, 111, 25],
        [earlier.id, task, 5, 0],
      ]);
    },
  );

  it('[DET-55] [CL-DET-25] adds the chunks of a detection run chained after a collection run to the entry of its first run, the resumptions keeping the parent of the run they continue', async () => {
    const db = await database();
    const collection = await runAt(db, { task: 'news-collection', at: hoursAfter(0) });
    const cut = await cutAt(db, {
      task: 'detection',
      at: hoursAfter(1),
      parentRunId: collection.id,
    });
    const firstResumption = await resumptionOf(db, cut, {
      at: hoursAfter(2),
      result: 'interrupted',
    });
    const secondResumption = await resumptionOf(db, firstResumption, { at: hoursAfter(3) });

    await addRunCounters(db, cut.id, { articlesReceived: 1, articlesStillQueued: 40 });
    await addRunCounters(db, firstResumption.id, { articlesReceived: 10, articlesStillQueued: 25 });
    await Promise.all([
      addRunCounters(db, secondResumption.id, { articlesReceived: 100 }),
      addRunCounters(db, secondResumption.id, { articlesReceived: 1000 }),
    ]);

    expect([cut, firstResumption, secondResumption].map((run) => run.parentRunId)).toStrictEqual([
      collection.id,
      collection.id,
      collection.id,
    ]);
    expect(await entriesOf(db)).toStrictEqual([[cut.id, 'detection', 1111, 25]]);
    const [entry] = await runs(db);
    expect(entry?.startedAt).toBe(hoursAfter(1));
  });

  it('[DET-55] [CL-DET-25] gives a run an entry of its own when the run before it of its task ended', async () => {
    const db = await database();
    const finished = await runAt(db, { task: 'detection', at: hoursAfter(0) });
    const next = await resumptionOf(db, finished, { at: hoursAfter(1) });

    await addRunCounters(db, finished.id, { articlesReceived: 1 });
    await addRunCounters(db, next.id, { articlesReceived: 10 });

    expect(await entriesOf(db)).toStrictEqual([
      [next.id, 'detection', 10, 0],
      [finished.id, 'detection', 1, 0],
    ]);
  });

  it('[DET-55] [CL-DET-25] gives a run an entry of its own when it is not in the pass of the cut run before it', async () => {
    const db = await database();
    const cut = await cutAt(db, { task: 'detection', at: hoursAfter(0) });
    const next = await resumptionOf(db, cut, { at: hoursAfter(1), passId: NEXT_PASS });

    await addRunCounters(db, cut.id, { articlesReceived: 1 });
    await addRunCounters(db, next.id, { articlesReceived: 10 });

    expect(await entriesOf(db)).toStrictEqual([
      [next.id, 'detection', 10, 0],
      [cut.id, 'detection', 1, 0],
    ]);
  });

  it('[DET-55] [CL-DET-25] gives a run an entry of its own when its parent run is not that of the cut run before it', async () => {
    const db = await database();
    const first = await runAt(db, { task: 'news-collection', at: hoursAfter(0) });
    const second = await runAt(db, { task: 'news-collection', at: hoursAfter(1) });
    const cutChained = await cutAt(db, {
      task: 'detection',
      at: hoursAfter(2),
      parentRunId: first.id,
    });
    const cutParentless = await cutAt(db, { task: 'classification-resume', at: hoursAfter(3) });
    const otherParent = await resumptionOf(db, cutChained, {
      at: hoursAfter(4),
      parentRunId: second.id,
    });
    const gainedParent = await resumptionOf(db, cutParentless, {
      at: hoursAfter(5),
      parentRunId: first.id,
    });

    await addRunCounters(db, cutChained.id, { articlesReceived: 1 });
    await addRunCounters(db, cutParentless.id, { articlesReceived: 2 });
    await addRunCounters(db, otherParent.id, { articlesReceived: 10 });
    await addRunCounters(db, gainedParent.id, { articlesReceived: 20 });

    expect(await entriesOf(db)).toStrictEqual([
      [gainedParent.id, 'classification-resume', 20, 0],
      [otherParent.id, 'detection', 10, 0],
      [cutParentless.id, 'classification-resume', 2, 0],
      [cutChained.id, 'detection', 1, 0],
    ]);
  });

  it('[DET-55] [CL-DET-25] gives a run an entry of its own when the cut run before it is of another task', async () => {
    const db = await database();
    const cut = await cutAt(db, { task: 'classification-resume', at: hoursAfter(0) });
    const detection = await runAt(db, { task: 'detection', at: hoursAfter(1) });

    await addRunCounters(db, cut.id, { articlesReceived: 1 });
    await addRunCounters(db, detection.id, { articlesReceived: 20 });

    expect(await entriesOf(db)).toStrictEqual([
      [detection.id, 'detection', 20, 0],
      [cut.id, 'classification-resume', 1, 0],
    ]);
  });

  it('[DET-55] [CL-DET-25] puts a resumption that started at the very instant of the cut run after it, by id', async () => {
    const db = await database();
    const cut = await cutAt(db, { task: 'detection', at: hoursAfter(0) });
    const resumed = await resumptionOf(db, cut, { at: hoursAfter(0) });

    await addRunCounters(db, cut.id, { articlesReceived: 1 });
    await addRunCounters(db, resumed.id, { articlesReceived: 10 });

    expect(await entriesOf(db)).toStrictEqual([[cut.id, 'detection', 11, 0]]);
  });

  it('[DET-55] [CL-DET-25] makes a resumption the first of its chain once the purge deleted the run it continues', async () => {
    const db = await database();
    const cut = await cutAt(db, { task: 'detection', at: hoursAfter(0) });
    const resumed = await resumptionOf(db, cut, { at: hoursAfter(1) });
    await db.delete(taskRuns).where(eq(taskRuns.id, cut.id));

    await addRunCounters(db, resumed.id, { articlesReceived: 4 });

    expect(await entriesOf(db)).toStrictEqual([[resumed.id, 'detection', 4, 0]]);
  });

  it('[DET-55] [CL-DET-25] [TRV-30] adds the chunks of a detection run that the scheduler cut and resumed to the entry of the cut run', async () => {
    const db = await database();
    // Detection chained after the news collection, as `catch-up.test.ts` of the scheduler seeds
    // it: cut after one chunk, which counted 1 article and left 40.
    const collection = await runAt(db, {
      task: 'news-collection',
      at: hoursAfter(0),
      dueAt: new Date(hoursAfter(0)),
      finishedAt: new Date(hoursAfter(0) + MINUTE_MS),
    });
    const cut = await runAt(db, {
      task: 'detection',
      at: toEpochMs(hoursAfter(0) + MINUTE_MS),
      dueAt: new Date(hoursAfter(0) + MINUTE_MS),
      progressAt: new Date(hoursAfter(0) + 2 * MINUTE_MS),
      parentRunId: collection.id,
      cursor: 'd',
      result: null,
      finishedAt: null,
    });
    await addRunCounters(db, cut.id, { articlesReceived: 1, articlesStillQueued: 40 });
    vi.resetModules();
    vi.stubEnv('EGOSCOPE_FAKES', 'runtime-cache');
    vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_test');
    vi.stubGlobal(PROCESS_FAKE, undefined);
    const { execute } = await import('@/lib/scheduler');
    const seen: { runId: number; cursor: string | null }[] = [];

    // The resumption's chunk counts 10 articles and leaves 25.
    onTestFinished(installFakeClock(fixedClock(PASS_AT)));
    await execute(db, [
      {
        key: 'detection',
        schedules: [{ kind: 'chained', after: ['news-collection'] }],
        run: async ({ db: taskDb, runId, cursor }) => {
          seen.push({ runId, cursor });
          await addRunCounters(taskDb, runId, { articlesReceived: 10, articlesStillQueued: 25 });
          return { kind: 'done', result: 'succeeded' };
        },
      },
    ]);

    const rows = await db.select().from(taskRuns).orderBy(taskRuns.id);
    const resumption = rows.at(-1);
    expect(
      rows.map(({ taskKey, result, parentRunId, passId }) => [
        taskKey,
        result,
        parentRunId,
        passId,
      ]),
    ).toStrictEqual([
      ['news-collection', 'succeeded', null, PASS],
      ['detection', 'interrupted', collection.id, PASS],
      ['detection', 'succeeded', collection.id, PASS],
    ]);
    expect(seen).toStrictEqual([{ runId: resumption?.id, cursor: 'd' }]);
    expect(await entriesOf(db)).toStrictEqual([[cut.id, 'detection', 11, 25]]);
  });
});
