import { randomUUID } from 'node:crypto';

import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import { collectionGaps, createTestDatabase } from '@/lib/db';
import { record } from '@/lib/journal';
import { createFakePressFeeds } from '@/lib/press-feeds';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertCollectionRun,
  insertPressSource,
  insertSourceRead,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';
import fixtures from '@data/fixtures/collection/run-feeds.json';

import { isFeedTooShort, testGap } from './read-gap';

import type { GapRead } from './read-gap';
import type { Database } from '@/lib/db';
import type { FakeFeed, FeedItem } from '@/lib/press-feeds';
import type { TaskKey } from '@/lib/wake-plan';

// The instant of the reads, 23:00 in Paris, from which the fixture's items are dated.
const AT = toEpochMs(Date.UTC(2026, 10, 20, 22));
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const SIX_DAYS_AGO = toEpochMs(AT - 6 * DAY_MS);
// The oldest item of the four-day feed, at midnight UTC on 17 November.
const OLDEST = toEpochMs(Date.UTC(2026, 10, 17));
const FEED = 'https://ridgeway.example.test/feed.xml';

/** The items that a read of `feed` gives, as the press-feeds port reads them. */
async function itemsOf(feed: FakeFeed): Promise<readonly FeedItem[]> {
  const fake = createFakePressFeeds();
  fake.publish(FEED, feed);
  const context = { deadline: toEpochMs(AT + 1), signal: new AbortController().signal };
  const read = await fake.readFeed(context, { url: FEED, knownVersion: null });
  if (!read.ok || read.value.kind !== 'read') {
    throw new Error('The fake did not serve the feed.');
  }
  return read.value.feed.items;
}

describe('the gap test of a read', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(AT)));
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
  }, DATABASE_TEST_TIMEOUT_MS);

  /** Tests the read of `feed` by a new source at `AT`, with R at `referenceAt`. */
  async function gapOf(feed: FakeFeed, referenceAt: number | null) {
    const source = await insertPressSource(db);
    const run = await insertCollectionRun(db);
    const read: GapRead = {
      pressSourceId: source.id,
      items: await itemsOf(feed),
      outletZone: null,
      referenceAt: referenceAt === null ? null : toEpochMs(referenceAt),
      taskRunId: run.id,
      readAt: AT,
    };
    const gapTest = await db.transaction(async (tx) => testGap(tx, read));
    return { gapTest, source, run };
  }

  /** The gap test of a read of `feed` by a new source, with R at `referenceAt`. */
  async function gapTestOf(feed: FakeFeed, referenceAt: number | null) {
    const { gapTest } = await gapOf(feed, referenceAt);
    return gapTest;
  }

  it('[COL-46] [CL-COL-13] [CA-COL-20] records a gap from R to the oldest item of the feed when it is after R', async () => {
    const { gapTest, source, run } = await gapOf(fixtures.feeds.fourDays, SIX_DAYS_AGO);
    expect(gapTest).toBe('gap_recorded');
    const { pressSourceId, gapStartAt, gapEndAt, detectedAt, taskRunId } = collectionGaps;
    const columns = { pressSourceId, gapStartAt, gapEndAt, detectedAt, taskRunId };
    const gaps = await db.select(columns).from(collectionGaps);
    expect(gaps).toStrictEqual([
      {
        pressSourceId: source.id,
        gapStartAt: new Date(SIX_DAYS_AGO),
        gapEndAt: new Date(OLDEST),
        detectedAt: new Date(AT),
        taskRunId: run.id,
      },
    ]);
    expect(OLDEST - SIX_DAYS_AGO).toBe(2 * DAY_MS + 2 * HOUR_MS);
  });

  it('[CL-COL-13] records no gap when the oldest item is not after R', async () => {
    expect(await gapTestOf(fixtures.feeds.fourDays, OLDEST)).toBe('no_gap');
    expect(await gapTestOf(fixtures.feeds.fourDays, OLDEST + 1)).toBe('no_gap');
    expect(await db.select().from(collectionGaps)).toStrictEqual([]);
  });

  it('[CL-COL-13] runs no gap test at a source’s first successful read, nor on a feed without a dated item', async () => {
    expect(await gapTestOf(fixtures.feeds.fourDays, null)).toBe('not_run');
    expect(await gapTestOf(fixtures.feeds.undated, SIX_DAYS_AGO)).toBe('not_run');
    expect(await db.select().from(collectionGaps)).toStrictEqual([]);
  });

  it('[COL-46] keeps every gap: a later read without a gap deletes none', async () => {
    await gapOf(fixtures.feeds.fourDays, SIX_DAYS_AGO);
    await gapOf(fixtures.feeds.fourDays, OLDEST);
    expect(await db.select().from(collectionGaps)).toHaveLength(1);
  });
});

describe(
  'a feed too short for the interval between two collections',
  { timeout: DATABASE_TEST_TIMEOUT_MS },
  () => {
    let db: Database;
    let pressSourceId: number;
    const passId = randomUUID();
    // The previous scheduled collection, at 16:30 in Paris.
    const PREVIOUS_AT = toEpochMs(AT - 6.5 * HOUR_MS);

    /** A run of `task` in the pass `pass`, started at `startedAt`. */
    async function startedRun(
      pass: string,
      startedAt: number,
      taskKey: TaskKey = 'news-collection',
    ) {
      const at = new Date(startedAt);
      const overrides = { passId: pass, startedAt: at, dueAt: at, finishedAt: at, taskKey };
      return insertCollectionRun(db, { overrides });
    }

    /** A pass that read the source at `at`, successfully unless it failed. */
    async function passThatRead(at: number, outcome: 'success' | 'failure' = 'success') {
      const run = await startedRun(randomUUID(), at);
      const failure = outcome === 'failure' ? { failureReason: 'unreachable' as const } : {};
      const overrides = { readAt: new Date(at), outcome, ...failure };
      await insertSourceRead(db, { taskRunId: run.id, pressSourceId, overrides });
      return run.passId ?? '';
    }

    /** Journals that the occurrence of `task` due at `dueAt` was missed. */
    async function missed(dueAt: number, task: TaskKey = 'news-collection') {
      await db.transaction(async (tx) =>
        record(tx, { messageKey: 'task_run_missed', params: { task, dueAt: toEpochMs(dueAt) } }),
      );
    }

    const isTooShort = async () =>
      db.transaction(async (tx) => isFeedTooShort(tx, { pressSourceId, passId }));

    beforeEach(async () => {
      onTestFinished(installFakeClock(fixedClock(AT)));
      const database = await createTestDatabase();
      db = database.db;
      onTestFinished(database.close);
      const source = await insertPressSource(db);
      pressSourceId = source.id;
      await startedRun(passId, AT);
    }, DATABASE_TEST_TIMEOUT_MS);

    it('[COL-46] [CL-COL-13] [CA-COL-21] holds when the previous pass of the collection read the source and no run was missed since', async () => {
      await passThatRead(PREVIOUS_AT - DAY_MS);
      await passThatRead(PREVIOUS_AT);
      // Neither another task's pass nor its missed run, nor a miss before the previous pass,
      // nor an earlier row of this pass, which a resumption follows, stands between the two.
      await startedRun(randomUUID(), AT - HOUR_MS, 'purge');
      await missed(AT - 2 * HOUR_MS, 'purge');
      await missed(PREVIOUS_AT - HOUR_MS);
      await missed(AT + HOUR_MS);
      await missed(PREVIOUS_AT);
      await missed(AT - 0.5 * HOUR_MS);
      await startedRun(passId, AT - 0.5 * HOUR_MS);
      expect(await isTooShort()).toBe(true);
    });

    it('[CL-COL-13] does not hold when the source’s previous successful read is two passes back', async () => {
      await passThatRead(PREVIOUS_AT - DAY_MS);
      const previous = await startedRun(randomUUID(), PREVIOUS_AT);
      const other = await insertPressSource(db);
      const overrides = { readAt: new Date(PREVIOUS_AT) };
      await insertSourceRead(db, { taskRunId: previous.id, pressSourceId: other.id, overrides });
      expect(await isTooShort()).toBe(false);
    });

    it('[CL-COL-13] does not hold when the previous pass failed to read the source', async () => {
      await passThatRead(PREVIOUS_AT - DAY_MS);
      await passThatRead(PREVIOUS_AT, 'failure');
      expect(await isTooShort()).toBe(false);
    });

    it('[CL-COL-13] does not hold when an occurrence of the collection was missed between the two passes', async () => {
      await passThatRead(PREVIOUS_AT);
      await missed(AT - 2 * HOUR_MS);
      expect(await isTooShort()).toBe(false);
    });

    it('[CL-COL-13] does not hold when the occurrence was missed after the first row of the previous pass and before its resumption', async () => {
      const previousPass = await passThatRead(PREVIOUS_AT);
      await missed(PREVIOUS_AT + HOUR_MS);
      await startedRun(previousPass, PREVIOUS_AT + 2 * HOUR_MS);
      expect(await isTooShort()).toBe(false);
    });

    it('[CL-COL-13] does not hold without a previous pass', async () => {
      expect(await isTooShort()).toBe(false);
    });

    it('throws for a pass in which no collection run started, which is a bug of the run', async () => {
      await expect(
        db.transaction(async (tx) => isFeedTooShort(tx, { pressSourceId, passId: randomUUID() })),
      ).rejects.toThrow(/^No collection run started in the pass /u);
    });
  },
);
