import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import { articles, articleSightings, createTestDatabase } from '@/lib/db';
import { getParams } from '@/lib/params';
import { createFakePressFeeds } from '@/lib/press-feeds';
import { DATABASE_TEST_TIMEOUT_MS, insertCollectionRun, insertPressSource } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';
import fixtures from '@data/fixtures/collection/run-feeds.json';

import { recordItems } from './read-items';

import type { ItemsRead } from './read-items';
import type { Database } from '@/lib/db';
import type { FakeFeed, FeedItem } from '@/lib/press-feeds';

// The instant of the reads, 23:00 in Paris, from which the fixture's items are dated.
const AT = toEpochMs(Date.UTC(2026, 10, 20, 22));
const DAY_MS = 86_400_000;
const MAX_AGE_MS = 3 * DAY_MS;
const FEED = 'https://bayside.example.test/feed.xml';
const NO_COUNT = {
  newArticles: 0,
  duplicates: 0,
  tooOld: 0,
  incomplete: 0,
  unsupportedLanguage: 0,
  dateAnomalies: 0,
};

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

describe('the items of a successful read', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(AT)));
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
  }, DATABASE_TEST_TIMEOUT_MS);

  /** Records `items` as read now by a new source of `outletName` in the run `taskRun`, or a new one. */
  async function record(
    items: readonly FeedItem[],
    outletName = 'Bayside Hoops Wire',
    taskRun?: Awaited<ReturnType<typeof insertCollectionRun>>,
  ) {
    const source = await insertPressSource(db, { overrides: { outletName } });
    const run = taskRun ?? (await insertCollectionRun(db));
    const read: ItemsRead = {
      source,
      taskRunId: run.id,
      collectedAt: AT,
      params: await getParams(db),
      admittedAgeMs: MAX_AGE_MS,
    };
    const counters = await db.transaction(async (tx) => recordItems(tx, items, read));
    return { source, run, counters };
  }

  const stored = async () =>
    db
      .select({
        title: articles.title,
        retainedAt: articles.retainedPublishedAt,
        precision: articles.retainedPublishedAtPrecision,
        status: articles.processingStatus,
        runId: articles.firstTaskRunId,
      })
      .from(articles)
      .orderBy(asc(articles.id));

  it('[COL-48] [COL-17] [COL-18] [CA-COL-08] [CA-COL-12] counts each item of the feed and stores only the complete ones in English or French', async () => {
    const { run, counters } = await record(await itemsOf(fixtures.feeds.mixed));
    expect(counters).toStrictEqual({
      ...NO_COUNT,
      itemsRead: 6,
      newArticles: 3,
      incomplete: 2,
      unsupportedLanguage: 1,
      dateAnomalies: 1,
    });
    const hour = (h: number) => new Date(Date.UTC(2026, 10, 20, h));
    const toAnalyze = { status: 'to_analyze', runId: run.id };
    expect(await stored()).toStrictEqual([
      {
        title: 'Bayside guard signs a two-year extension',
        retainedAt: new Date(AT),
        precision: 'approximate',
        ...toAnalyze,
      },
      {
        title: 'Bayside wins at home & climbs to third',
        retainedAt: hour(15),
        precision: 'exact',
        ...toAnalyze,
      },
      {
        title: 'Bayside trims its roster to fifteen',
        retainedAt: hour(14),
        precision: 'exact',
        ...toAnalyze,
      },
    ]);
  });

  it('[COL-24] [CA-COL-13] counts as too old and stores none of the items older than the admitted age, at a new source’s first read', async () => {
    const { counters } = await record(await itemsOf(fixtures.feeds.archive));
    expect(counters).toStrictEqual({ ...NO_COUNT, itemsRead: 5, newArticles: 2, tooOld: 3 });
    const rows = await stored();
    expect(rows.map(({ title }) => title)).toStrictEqual([
      'Lakeshore rookie posts a double-double',
      'Lakeshore coach praises the bench',
    ]);
  });

  it('[COL-48] [CA-COL-09] [COL-33] counts an article collected the day before and still offered as a duplicate, which never goes back to detection', async () => {
    const items = await itemsOf(fixtures.feeds.archive);
    const first = await record(items);
    await db
      .update(articles)
      .set({ processingStatus: 'awaiting_classification' })
      .where(eq(articles.processingStatus, 'to_analyze'));
    const next = await insertCollectionRun(db);
    const read: ItemsRead = {
      source: first.source,
      taskRunId: next.id,
      collectedAt: toEpochMs(AT + DAY_MS),
      params: await getParams(db),
      admittedAgeMs: MAX_AGE_MS,
    };
    const counters = await db.transaction(async (tx) => recordItems(tx, items.slice(0, 2), read));
    expect(counters).toStrictEqual({ ...NO_COUNT, itemsRead: 2, duplicates: 2 });
    expect(await stored()).toStrictEqual([
      expect.objectContaining({ status: 'awaiting_classification', runId: first.run.id }),
      expect.objectContaining({ status: 'awaiting_classification', runId: first.run.id }),
    ]);
  });

  it('[COL-31] [COL-48] counts an article that two sources offer in one run as new for the first source only', async () => {
    const archive = await itemsOf(fixtures.feeds.archive);
    const items = archive.slice(0, 1);
    const first = await record(items, 'Lakeshore Daily');
    const second = await record(items, 'Hoops Aggregator', first.run);
    expect(first.counters).toStrictEqual({ ...NO_COUNT, itemsRead: 1, newArticles: 1 });
    expect(second.counters).toStrictEqual({ ...NO_COUNT, itemsRead: 1, duplicates: 1 });
    const sightings = await db
      .select({ pressSourceId: articleSightings.pressSourceId })
      .from(articleSightings)
      .orderBy(asc(articleSightings.id));
    expect(sightings).toStrictEqual([
      { pressSourceId: first.source.id },
      { pressSourceId: second.source.id },
    ]);
    expect(await stored()).toStrictEqual([expect.objectContaining({ runId: first.run.id })]);
  });

  it('cuts a stripped title to 500 characters', async () => {
    const title = `<i>${'Ridgeway '.repeat(80)}</i>`;
    const link = 'https://ridgeway.example.test/a/long';
    await record(await itemsOf({ items: [{ link, title, published: '2026-11-20T21:00:00Z' }] }));
    const [article] = await stored();
    expect(article?.title).toBe(`${'Ridgeway '.repeat(55)}Ridge`);
  });
});
