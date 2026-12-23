import { randomUUID } from 'node:crypto';

import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { ZodError } from 'zod';

import {
  articles,
  collectionGaps,
  collectionSourceReads,
  createTestDatabase,
  incidents,
  journalEntries,
  outboxFacts,
  pressSources,
  taskRuns,
} from '@/lib/db';
import { setParam } from '@/lib/params';
import { fakePressFeeds } from '@/lib/press-feeds';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertCollectionRun,
  insertPressSource,
  insertSourceRead,
} from '@/lib/testing';
import { fixedClock, installFakeClock, now, toEpochMs } from '@/lib/time';

import { setSourceActivation } from './source-activation';

import type { Database } from '@/lib/db';
import type { FakeFeed, FakePressFeeds, PressFeedsError } from '@/lib/press-feeds';
import type { RunRequest, ScheduledTask } from '@/lib/scheduler';
import type { FixedClock } from '@/lib/time';

// An on-demand run asked in a test starts no pass of its own.
vi.mock(import('next/server'), () => ({ after: vi.fn() }));
vi.mock(import('node:timers/promises'), async (importOriginal) => ({
  ...(await importOriginal()),
  setTimeout: vi.fn(),
}));

const PROCESS_FAKE = Symbol.for('egoscope.press-feeds.fake');
const AT = toEpochMs(Date.UTC(2026, 10, 20, 22));
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
// The reads of one source at the default three: 3 × 15 seconds and pauses of 3 then 6.
const SOURCE_BUDGET_MS = 54_000;
// The reads of one source at two: 2 × 15 seconds and a pause of 3.
const TWO_READS_BUDGET_MS = 33_000;
const UNREACHABLE: PressFeedsError = { kind: 'unreachable' };
const EVERY_READ_FAILS = [UNREACHABLE, UNREACHABLE, UNREACHABLE];
const CRASH = 'The process stopped.';
const feedAt = (name: string) => `https://${name}.example.test/feed.xml`;
const story = (name: string, at: number) => ({
  link: `https://${name}.example.test/a/${String(at)}`,
  title: `${name} story of ${new Date(at).toISOString()}`,
  published: new Date(at).toISOString(),
});
/** `count` stories of Ridgeway, one every `everyMs` after `from`, the oldest first. */
const posts = (from: number, count: number, everyMs: number) =>
  Array.from({ length: count }, (_, rank) => story('ridgeway', from + (rank + 1) * everyMs));

/** A schedule's next occurrence, due at AT in every pass, so that a pass starts a scheduled run. */
async function dueInEveryPass() {
  await Promise.resolve();
  return AT;
}

/** The run module of a fresh process, over the fake press feeds or, misconfigured, without them. */
async function load(hasFakes: boolean) {
  vi.resetModules();
  vi.stubEnv('EGOSCOPE_FAKES', hasFakes ? 'press-feeds' : '');
  if (!hasFakes) {
    vi.stubEnv('LOG_LEVEL', 'INFO');
  }
  return import('./run');
}

describe('a collection run', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let clock: FixedClock;
  let feeds: FakePressFeeds;
  let loaded: Awaited<ReturnType<typeof load>>;
  // The reads that reached the feeds, by address; the time that each read takes; the
  // address whose next read stops the process.
  let reached: string[];
  let readMs: number;
  let crashAt: string | null;
  const { signal } = new AbortController();

  beforeEach(async () => {
    vi.stubGlobal(PROCESS_FAKE, undefined);
    clock = fixedClock(AT);
    onTestFinished(installFakeClock(clock));
    loaded = await load(true);
    feeds = fakePressFeeds();
    [reached, readMs, crashAt] = [[], 0, null];
    const read = feeds.readFeed;
    vi.spyOn(feeds, 'readFeed').mockImplementation(async (context, request) => {
      if (request.url === crashAt) {
        crashAt = null;
        throw new Error(CRASH);
      }
      reached.push(request.url);
      clock.advance(readMs);
      return read(context, request);
    });
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
  }, DATABASE_TEST_TIMEOUT_MS);

  /** An active source of `name`, its feed `feed`, one story of an hour ago unless given. */
  async function source(
    name: string,
    overrides: Partial<typeof pressSources.$inferInsert> = {},
    feed?: FakeFeed,
  ) {
    feeds.publish(feedAt(name), feed ?? { items: [story(name, AT - HOUR_MS)] });
    return insertPressSource(db, { overrides: { feedUrl: feedAt(name), ...overrides } });
  }

  /**
   * A run of the pass `passId` started at `startedAt` by `trigger`; written as finished,
   * since its chunks read only its rows, and one task has one running run at most.
   */
  async function startRun(
    passId: string = randomUUID(),
    startedAt: number = now(),
    trigger: 'scheduled' | 'on_demand' = 'scheduled',
  ) {
    const at = new Date(startedAt);
    return insertCollectionRun(db, { overrides: { passId, startedAt: at, dueAt: at, trigger } });
  }

  /**
   * The resumption of `stopped` as the scheduler writes it (TRV-30): `stopped` closed as
   * interrupted, then a new row of its pass, its parent and its trigger, started now.
   */
  async function resume(stopped: Awaited<ReturnType<typeof startRun>>) {
    const interrupted = { result: 'interrupted' } as const;
    await db.update(taskRuns).set(interrupted).where(eq(taskRuns.id, stopped.id));
    return startRun(stopped.passId ?? '', now(), stopped.trigger);
  }

  /** Runs one chunk of `run` from `cursor` with a budget ending at `endsAt`. */
  async function runChunk(
    run: Awaited<ReturnType<typeof startRun>>,
    endsAt = now() + DAY_MS,
    cursor: string | null = null,
  ) {
    const chunk = {
      runId: run.id,
      passId: run.passId ?? '',
      cursor,
      endsAt: toEpochMs(endsAt),
      signal,
    };
    return loaded.runCollection(db, chunk);
  }

  const SUCCEEDED = { kind: 'done', result: 'succeeded' };
  const reads = async () =>
    db
      .select({
        runId: collectionSourceReads.taskRunId,
        sourceId: collectionSourceReads.pressSourceId,
        outcome: collectionSourceReads.outcome,
      })
      .from(collectionSourceReads)
      .orderBy(asc(collectionSourceReads.id));
  const collectOnce = async () => runChunk(await startRun());
  const warning = async () =>
    db
      .select({ status: incidents.status })
      .from(incidents)
      .where(eq(incidents.kind, 'feed_too_short'));
  const gapRows = async () =>
    db
      .select({
        pressSourceId: collectionGaps.pressSourceId,
        start: collectionGaps.gapStartAt,
        end: collectionGaps.gapEndAt,
      })
      .from(collectionGaps);
  const streakOf = async (pressSourceId: number) =>
    db
      .select({
        runs: pressSources.consecutiveFailedRuns,
        since: pressSources.failureStreakStartedAt,
      })
      .from(pressSources)
      .where(eq(pressSources.id, pressSourceId));

  it('[COL-13] [COL-09] [COL-10] [COL-41] reads each active source once, never a deactivated or withdrawn one, and counts a failing source’s run once', async () => {
    const working = await source('bayside');
    const failing = await source('lakeshore');
    await source('ridgeway', { activationStatus: 'deactivated' });
    await source('harbor', { activationStatus: 'withdrawn', withdrawnAt: new Date(AT) });
    // A read of an earlier pass does not count as a read of this one.
    const earlier = await startRun();
    await insertSourceRead(db, { taskRunId: earlier.id, pressSourceId: working.id });
    feeds.failNext(feedAt('lakeshore'), EVERY_READ_FAILS);
    const run = await startRun();
    const result = await runChunk(run);
    expect({ result, reached }).toStrictEqual({
      result: SUCCEEDED,
      reached: [feedAt('bayside'), ...EVERY_READ_FAILS.map(() => feedAt('lakeshore'))],
    });
    const rows = await reads();
    expect(rows.slice(1)).toStrictEqual([
      { runId: run.id, sourceId: working.id, outcome: 'success' },
      { runId: run.id, sourceId: failing.id, outcome: 'failure' },
    ]);
    expect(await streakOf(failing.id)).toStrictEqual([{ runs: 1, since: new Date(AT) }]);
  });

  it('[COL-44] [COL-13] answers succeeded once every source is read, even when every one failed, the incident opened under the run’s pass', async () => {
    const bayside = await source('bayside');
    await source('lakeshore');
    feeds.failNext(feedAt('bayside'), EVERY_READ_FAILS);
    feeds.failNext(feedAt('lakeshore'), EVERY_READ_FAILS);
    const run = await startRun();
    expect(await runChunk(run)).toStrictEqual(SUCCEEDED);
    const opened = { kind: 'incident_opened', passId: run.passId };
    expect(await db.select().from(outboxFacts)).toMatchObject([opened]);
    const incident = { kind: 'collection_impossible', status: 'open' };
    expect(await db.select().from(incidents)).toMatchObject([incident]);
    expect(await streakOf(bayside.id)).toStrictEqual([{ runs: 0, since: null }]);
  });

  it('[COL-15] [TRV-30] starts a source only when the budget leaves room for all its reads, and answers more with the sources read, whose success stands', async () => {
    const first = await source('bayside');
    const second = await source('lakeshore');
    const run = await startRun();
    const short = await runChunk(run, AT + SOURCE_BUDGET_MS - 1);
    expect({ short, reached: [...reached] }).toStrictEqual({
      short: { kind: 'more', cursor: '{"readSourceIds":[]}' },
      reached: [],
    });
    readMs = 1;
    const exact = await runChunk(run, AT + SOURCE_BUDGET_MS);
    const cursor = `{"readSourceIds":[${String(first.id)}]}`;
    expect(exact).toStrictEqual({ kind: 'more', cursor });
    // A chunk that reads nothing keeps the sources of the chunks before it.
    const next = await runChunk(run, now() + SOURCE_BUDGET_MS - 1, cursor);
    expect(next).toStrictEqual(exact);
    expect(await runChunk(run)).toStrictEqual(SUCCEEDED);
    const rows = await reads();
    expect({
      reached,
      sources: rows.map(({ sourceId }) => sourceId),
      streak: await streakOf(first.id),
    }).toStrictEqual({
      reached: [feedAt('bayside'), feedAt('lakeshore')],
      sources: [first.id, second.id],
      streak: [{ runs: 0, since: null }],
    });
  });

  it('[COL-15] resumed after a stop between a read and the save of the cursor, reads no source twice and counts each once', async () => {
    const failing = await source('bayside');
    const second = await source('lakeshore');
    feeds.failNext(feedAt('bayside'), EVERY_READ_FAILS);
    crashAt = feedAt('lakeshore');
    const stopped = await startRun();
    await expect(runChunk(stopped)).rejects.toThrow(CRASH);
    clock.advance(5 * MINUTE_MS);
    const resumed = await resume(stopped);
    const result = await runChunk(resumed);
    expect({ result, reached }).toStrictEqual({
      result: SUCCEEDED,
      reached: [...EVERY_READ_FAILS.map(() => feedAt('bayside')), feedAt('lakeshore')],
    });
    expect(await reads()).toStrictEqual([
      { runId: stopped.id, sourceId: failing.id, outcome: 'failure' },
      { runId: resumed.id, sourceId: second.id, outcome: 'success' },
    ]);
    const failures = await db
      .select({ key: journalEntries.messageKey })
      .from(journalEntries)
      .where(eq(journalEntries.messageKey, 'service_call_failed'));
    const stored = await db.select({ title: articles.title }).from(articles);
    expect({ streak: await streakOf(failing.id), failures, stored }).toStrictEqual({
      streak: [{ runs: 1, since: new Date(AT) }],
      failures: [{ key: 'service_call_failed' }],
      stored: [{ title: story('lakeshore', AT - HOUR_MS).title }],
    });
  });

  it('[COL-15] [COL-41] resumed after a stop that followed the run’s last read, reads nothing again and counts no failure twice', async () => {
    const failing = await source('bayside');
    await source('lakeshore');
    feeds.failNext(feedAt('bayside'), EVERY_READ_FAILS);
    const stopped = await startRun();
    readMs = 1;
    const cursor = `{"readSourceIds":[${String(failing.id)}]}`;
    expect(await runChunk(stopped, AT + SOURCE_BUDGET_MS)).toStrictEqual({ kind: 'more', cursor });
    expect(await runChunk(stopped, undefined, cursor)).toStrictEqual(SUCCEEDED);
    // The process stopped before the scheduler wrote the result: a new row of the pass
    // resumes from the cursor that the scheduler saved.
    clock.advance(5 * MINUTE_MS);
    const resumed = await resume(stopped);
    expect(await runChunk(resumed, undefined, cursor)).toStrictEqual(SUCCEEDED);
    const rows = await reads();
    expect({
      reached: reached.length,
      reads: rows.length,
      streak: await streakOf(failing.id),
    }).toStrictEqual({ reached: 4, reads: 2, streak: [{ runs: 1, since: new Date(AT + 3) }] });
  });

  it('[COL-41] [COL-09] applies the run’s failures in a later chunk when the sources left to read were deactivated meanwhile', async () => {
    const failing = await source('bayside');
    const second = await source('lakeshore');
    feeds.failNext(feedAt('bayside'), EVERY_READ_FAILS);
    const run = await startRun();
    readMs = 1;
    const cursor = `{"readSourceIds":[${String(failing.id)}]}`;
    expect(await runChunk(run, AT + SOURCE_BUDGET_MS)).toStrictEqual({ kind: 'more', cursor });
    const deactivated = { activationStatus: 'deactivated' } as const;
    await db.update(pressSources).set(deactivated).where(eq(pressSources.id, second.id));
    expect(await runChunk(run, undefined, cursor)).toStrictEqual(SUCCEEDED);
    // Three reads of a millisecond each came before the failed read's row.
    expect(await streakOf(failing.id)).toStrictEqual([{ runs: 1, since: new Date(AT + 3) }]);
  });

  it('[COL-13] goes on, and reads the sources after it, when the owner deactivates a source while an earlier one of the chunk is read', async () => {
    await source('bayside');
    const second = await source('lakeshore');
    const third = await source('harbor');
    // The chunk listed its sources before this change, which leaves the second one's
    // deactivation period open.
    const off = { active: false, expectedVersion: second.rowVersion };
    vi.mocked(feeds.readFeed).mockImplementationOnce(async (context, request) => {
      const changed = await db.transaction(async (tx) => setSourceActivation(tx, second.id, off));
      expect(changed).toMatchObject({ ok: true, value: { activationStatus: 'deactivated' } });
      return feeds.readFeed(context, request);
    });
    expect(await collectOnce()).toStrictEqual(SUCCEEDED);
    const rows = await reads();
    expect(rows.at(-1)).toMatchObject({ sourceId: third.id, outcome: 'success' });
  });

  it('[COL-15] [COL-41] resumed after the run’s last read, leaves a source added since to the next run and counts no failure twice', async () => {
    const failing = await source('bayside');
    feeds.failNext(feedAt('bayside'), EVERY_READ_FAILS);
    const stopped = await startRun();
    expect(await runChunk(stopped)).toStrictEqual(SUCCEEDED);
    // The process stopped before the scheduler wrote the result, then the owner added a
    // source; a new row of the pass resumes.
    clock.advance(5 * MINUTE_MS);
    await source('lakeshore');
    const resumed = await resume(stopped);
    expect(await runChunk(resumed)).toStrictEqual(SUCCEEDED);
    expect({
      reached: [...reached],
      reads: await reads(),
      streak: await streakOf(failing.id),
    }).toStrictEqual({
      reached: EVERY_READ_FAILS.map(() => feedAt('bayside')),
      reads: [{ runId: stopped.id, sourceId: failing.id, outcome: 'failure' }],
      streak: [{ runs: 1, since: new Date(AT) }],
    });
    expect(await collectOnce()).toStrictEqual(SUCCEEDED);
    expect(reached.slice(-2)).toStrictEqual([feedAt('bayside'), feedAt('lakeshore')]);
  });

  it('[COL-13] [CL-COL-20] reads every source again in each run of a pass that resumes none, an on-demand run then a scheduled one, with a source added during the pass', async () => {
    const [bayside, lakeshore] = [await source('bayside'), await source('lakeshore')];
    crashAt = feedAt('lakeshore');
    const stopped = await startRun();
    await expect(runChunk(stopped)).rejects.toThrow(CRASH);
    clock.advance(MINUTE_MS);
    const resumed = await resume(stopped);
    expect(await runChunk(resumed)).toStrictEqual(SUCCEEDED);
    clock.advance(MINUTE_MS);
    const harbor = await source('harbor');
    clock.advance(MINUTE_MS);
    const onDemand = await startRun(stopped.passId ?? '', now(), 'on_demand');
    expect(await runChunk(onDemand)).toStrictEqual(SUCCEEDED);
    clock.advance(MINUTE_MS);
    const scheduled = await startRun(stopped.passId ?? '');
    expect(await runChunk(scheduled)).toStrictEqual(SUCCEEDED);
    const every = [bayside, lakeshore, harbor];
    const again = every.map(({ feedUrl }) => feedUrl);
    const rows = await reads();
    expect({ reached, rows: rows.map(({ runId, sourceId }) => [runId, sourceId]) }).toStrictEqual({
      reached: [feedAt('bayside'), feedAt('lakeshore'), ...again, ...again],
      rows: [
        [stopped.id, bayside.id],
        [resumed.id, lakeshore.id],
        ...[onDemand, scheduled].flatMap((run) => every.map(({ id }) => [run.id, id])),
      ],
    });
  });

  it('[CA-COL-24] [COL-14] [COL-13] defers an on-demand collection asked during a scheduled one, then reads every source again in the same pass without a duplicate', async () => {
    await source('bayside');
    const { execute } = await import('@/lib/scheduler');
    const { requestOnDemand } = await import('./on-demand');
    const taps: RunRequest[] = [];
    const collection: ScheduledTask = {
      key: 'news-collection',
      schedules: [{ kind: 'computed', nextDueAt: dueInEveryPass }],
      run: async ({ runId, passId, cursor, budget }) => {
        if (taps.length === 0) {
          taps.push(await requestOnDemand(db, [collection]));
        }
        return loaded.runCollection(db, { runId, passId, cursor, endsAt: budget.endsAt, signal });
      },
    };
    readMs = 1;
    expect(await execute(db, [collection])).toMatchObject({ ok: true });
    const runs = await db.select().from(taskRuns).orderBy(asc(taskRuns.id));
    const [first, second] = runs;
    const counts = await db
      .select({ items: collectionSourceReads.itemsRead, new: collectionSourceReads.newArticles })
      .from(collectionSourceReads)
      .orderBy(asc(collectionSourceReads.id));
    const stored = await db.select({ id: articles.id }).from(articles);
    expect({
      taps,
      runs: runs.map(({ trigger, result }) => [trigger, result]),
      samePass: first?.passId === second?.passId,
      after: (second?.startedAt?.getTime() ?? 0) >= (first?.finishedAt?.getTime() ?? Infinity),
      reached,
      counts,
      stored: stored.length,
    }).toStrictEqual({
      taps: [{ ok: true, deferred: true }],
      runs: [
        ['scheduled', 'succeeded'],
        ['on_demand', 'succeeded'],
      ],
      samePass: true,
      after: true,
      reached: [feedAt('bayside'), feedAt('bayside')],
      counts: [
        { items: 1, new: 1 },
        { items: 1, new: 0 },
      ],
      stored: 1,
    });
  });

  it('[COL-24] admits an item exactly 3 days old at the parameter’s default, and counts one a millisecond older as too old', async () => {
    const items = [story('bayside', AT - 3 * DAY_MS), story('bayside', AT - 3 * DAY_MS - 1)];
    await source('bayside', {}, { items });
    expect(await collectOnce()).toStrictEqual(SUCCEEDED);
    const [read] = await db.select().from(collectionSourceReads);
    const stored = await db.select({ title: articles.title }).from(articles);
    expect(read).toMatchObject({ itemsRead: 2, newArticles: 1, tooOld: 1 });
    expect(stored).toStrictEqual([{ title: items[0]?.title }]);
  });

  it('throws for a cursor that no chunk of a collection wrote, which is a bug of its handler', async () => {
    await source('bayside');
    const run = await startRun();
    const chunkFrom = async (cursor: string) => runChunk(run, undefined, cursor);
    // The link check's cursor, one with a key more, and identifiers that no source can have.
    const foreign = ['{"checked":3,"notFound":1}', '{"readSourceIds":[1],"done":true}'];
    for (const cursor of [...foreign, '{"readSourceIds":[0]}', '{"readSourceIds":[1.5]}']) {
      await expect(chunkFrom(cursor)).rejects.toThrow(ZodError);
    }
    // A text that is no JSON.
    await expect(chunkFrom('not a cursor')).rejects.toThrow(SyntaxError);
    expect({ reached, reads: await reads() }).toStrictEqual({ reached: [], reads: [] });
  });

  it('[COL-13] [CL-COL-09] reads a source at most collection.readAttempts times, and keeps that many reads of the budget for it', async () => {
    const failing = await source('bayside');
    feeds.failNext(feedAt('bayside'), EVERY_READ_FAILS);
    const change = { key: 'collection.readAttempts', value: 2, expectedVersion: 0 } as const;
    expect(await db.transaction(async (tx) => setParam(tx, change))).toMatchObject({ ok: true });
    expect(await runChunk(await startRun(), AT + TWO_READS_BUDGET_MS)).toStrictEqual(SUCCEEDED);
    expect(reached).toStrictEqual([feedAt('bayside'), feedAt('bayside')]);
    const [read] = await db.select().from(collectionSourceReads);
    expect(read).toMatchObject({ pressSourceId: failing.id, outcome: 'failure', readAttempts: 2 });
  });

  it('[COL-45] [CL-COL-04] measures the time since R from the start of the chunk’s own run row, a resumption’s included, with the maximum age in force then', async () => {
    // R is 47 hours before the run's first row, which stops before its read, and 49 before
    // its resumption; the maximum age goes from 3 days to 2 between them. Only the own row's
    // start and age apply catch-up, which admits 48 + 49 hours; the item is 96 hours old then.
    const lastRead = new Date(AT - 47 * HOUR_MS);
    const readBefore = { firstSuccessfulReadAt: lastRead, lastSuccessfulReadAt: lastRead };
    await source('bayside', readBefore, { items: [story('bayside', AT - 94 * HOUR_MS)] });
    crashAt = feedAt('bayside');
    const stopped = await startRun();
    await expect(runChunk(stopped)).rejects.toThrow(CRASH);
    clock.advance(HOUR_MS);
    const change = { key: 'collection.maxArticleAgeDays', value: 2, expectedVersion: 0 } as const;
    expect(await db.transaction(async (tx) => setParam(tx, change))).toMatchObject({ ok: true });
    clock.advance(HOUR_MS);
    expect(await runChunk(await resume(stopped))).toStrictEqual(SUCCEEDED);
    const [read] = await db.select().from(collectionSourceReads);
    expect(read).toMatchObject({ newArticles: 1, tooOld: 0, catchUpReferenceAt: lastRead });
  });

  it('[COL-13] [TRV-30] gives each read the chunk’s signal and a deadline that never passes the end of its budget', async () => {
    await source('bayside');
    // Each read lasts 20 seconds, past its deadline, and fails.
    readMs = 20_000;
    expect(await runChunk(await startRun(), AT + SOURCE_BUDGET_MS)).toStrictEqual(SUCCEEDED);
    const contexts = vi.mocked(feeds.readFeed).mock.calls.map(([context]) => context);
    expect(contexts.map(({ deadline }) => deadline - AT)).toStrictEqual([15_000, 35_000, 54_000]);
    expect(contexts.every((context) => context.signal === signal)).toBe(true);
  });

  it('[COL-24] [CL-COL-04] applies the maximum age in force at the run’s start, not a change made since', async () => {
    const items = [story('bayside', AT - 2 * DAY_MS), story('bayside', AT - 4 * DAY_MS)];
    // Added before the run started, which reads only the sources active at its start.
    await source('bayside', { publicSportsPressAttestedAt: new Date(AT - DAY_MS) }, { items });
    const run = await startRun(randomUUID(), AT - HOUR_MS);
    const change = { key: 'collection.maxArticleAgeDays', value: 5, expectedVersion: 0 } as const;
    expect(await db.transaction(async (tx) => setParam(tx, change))).toMatchObject({ ok: true });
    clock.advance(MINUTE_MS);
    expect(await runChunk(run)).toStrictEqual(SUCCEEDED);
    const [read] = await db.select().from(collectionSourceReads);
    expect(read).toMatchObject({ itemsRead: 2, tooOld: 1, newArticles: 1 });
  });

  it('throws for a run that has not started, which is a bug of its handler', async () => {
    await source('bayside');
    const waiting = { passId: null, startedAt: null, finishedAt: null, result: null };
    const run = await insertCollectionRun(db, { overrides: { trigger: 'on_demand', ...waiting } });
    await expect(runChunk(run)).rejects.toThrow(
      `The collection run ${String(run.id)} has not started.`,
    );
  });

  it('[COL-46] [CA-COL-21] [CL-COL-13] [CL-COL-24] raises “Add a collection time” for a 20-item feed posting 50 a day, and closes it at a read without a gap', async () => {
    const kept = posts(AT - DAY_MS, 20, HOUR_MS).toReversed();
    const ridgeway = await source('ridgeway', {}, { keeps: 20, items: kept });
    const results = [await collectOnce()];
    clock.advance(DAY_MS);
    const burst = posts(AT, 50, 28 * MINUTE_MS);
    for (const item of burst) {
      feeds.post(feedAt('ridgeway'), item);
    }
    results.push(await collectOnce());
    const afterBurst = { gaps: await gapRows(), warning: await warning() };
    clock.advance(HOUR_MS);
    feeds.post(feedAt('ridgeway'), story('ridgeway', now() - MINUTE_MS));
    results.push(await collectOnce());
    expect(results).toStrictEqual([SUCCEEDED, SUCCEEDED, SUCCEEDED]);
    const gap = { start: new Date(AT), end: new Date(AT + 31 * 28 * MINUTE_MS) };
    expect(afterBurst).toStrictEqual({
      gaps: [{ pressSourceId: ridgeway.id, ...gap }],
      warning: [{ status: 'open' }],
    });
    expect(await gapRows()).toStrictEqual(afterBurst.gaps);
    expect(await warning()).toStrictEqual([{ status: 'closed' }]);
  });

  it('[COL-13] reads and writes nothing and answers failed when the installation reads no press feed', async () => {
    await source('bayside');
    const run = await startRun();
    loaded = await load(false);
    expect(await runChunk(run)).toStrictEqual({ kind: 'done', result: 'failed' });
    expect(reached).toStrictEqual([]);
    expect(await reads()).toStrictEqual([]);
    expect(await db.select().from(journalEntries)).toStrictEqual([]);
  });
});
