import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import { articles, articleSightings, createTestDatabase, dedupTraces } from '@/lib/db';
import { getParams } from '@/lib/params';
import { createFakePressFeeds } from '@/lib/press-feeds';
import { DATABASE_TEST_TIMEOUT_MS, insertCollectionRun, insertPressSource } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';
import fixtures from '@data/fixtures/collection/run-feeds.json';

import { linkDigest } from './dedup';
import { recordItems } from './read-items';

import type { ItemsRead } from './read-items';
import type { PressSourceRow } from './types';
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

  /** Records `items` as read now by a new source of `outlet` in the run `taskRun`, or a new one. */
  async function record(
    items: readonly FeedItem[],
    outlet: Partial<Pick<PressSourceRow, 'outletName' | 'outletTimeZone' | 'language'>> = {},
    taskRun?: Awaited<ReturnType<typeof insertCollectionRun>>,
  ) {
    const overrides = { outletName: 'Bayside Hoops Wire', ...outlet };
    const source = await insertPressSource(db, { overrides });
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
        outlet: articles.outletName,
        excerpt: articles.excerpt,
        language: articles.language,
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
      itemsRead: 7,
      newArticles: 3,
      incomplete: 3,
      unsupportedLanguage: 1,
      dateAnomalies: 1,
    });
    const hour = (h: number) => new Date(Date.UTC(2026, 10, 20, h));
    const toAnalyze = { status: 'to_analyze', runId: run.id, language: 'en' };
    const ownOutlet = { outlet: 'Bayside Hoops Wire', excerpt: null };
    expect(await stored()).toStrictEqual([
      {
        title: 'Bayside guard signs a two-year extension',
        ...ownOutlet,
        retainedAt: new Date(AT),
        precision: 'approximate',
        ...toAnalyze,
      },
      {
        title: 'Bayside wins at home & climbs to third',
        outlet: 'Courtside Wire',
        excerpt: 'A late run sealed it.',
        retainedAt: hour(15),
        precision: 'exact',
        ...toAnalyze,
      },
      {
        title: 'Bayside trims its roster to fifteen',
        ...ownOutlet,
        retainedAt: hour(14),
        precision: 'exact',
        ...toAnalyze,
      },
    ]);
    const sightings = await db
      .select({ identifier: articleSightings.feedItemId })
      .from(articleSightings)
      .orderBy(asc(articleSightings.id));
    expect(sightings).toStrictEqual([
      { identifier: 'bayside-301' },
      { identifier: null },
      { identifier: null },
    ]);
  });

  it('[COL-17] [COL-18] [COL-24] [CA-COL-12] refuses an incomplete item or one in another language before its age, each in its own counter', async () => {
    const { counters } = await record(await itemsOf(fixtures.feeds.refusals));
    expect(counters).toStrictEqual({
      ...NO_COUNT,
      itemsRead: 4,
      incomplete: 2,
      unsupportedLanguage: 2,
    });
    expect(await stored()).toStrictEqual([]);
  });

  it('[COL-21] [COL-17] dates a date-only item at the end of its day in the outlet’s zone, and stores the language it declares', async () => {
    const link = 'https://bayside.example.test/2026/11/18/recap';
    const recap = { link, title: 'Bayside recap', published: '2026-11-18', language: 'fr' };
    const items = await itemsOf({ items: [recap] });
    await record(items, { outletTimeZone: 'America/New_York' });
    // 23:59:59.999 on 18 November in New York, at UTC−5.
    const endOfDay = new Date(Date.UTC(2026, 10, 19, 4, 59, 59, 999));
    expect(await stored()).toStrictEqual([
      expect.objectContaining({ retainedAt: endOfDay, precision: 'approximate', language: 'fr' }),
    ]);
  });

  it('[COL-17] stores an item that declares no language in the language of its source, and one that declares its own in that one', async () => {
    const published = '2026-11-20T21:00:00Z';
    const undeclared = {
      link: 'https://bayside.example.test/a/match',
      title: 'Bayside match',
      published,
    };
    const declared = {
      link: 'https://bayside.example.test/a/game',
      title: 'Bayside game',
      published,
      language: 'en',
    };
    const items = await itemsOf({ items: [undeclared, declared] });
    await record(items, { language: 'fr' });
    const rows = await stored();
    expect(rows.map(({ title, language }) => [title, language])).toStrictEqual([
      ['Bayside match', 'fr'],
      ['Bayside game', 'en'],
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

  it('[COL-22] [COL-48] counts the date anomaly of an item at each read that offers it, known or new', async () => {
    const tomorrow = new Date(AT + DAY_MS).toISOString();
    const link = 'https://bayside.example.test/a/tomorrow';
    const items = await itemsOf({ items: [{ link, title: 'Bayside plays', published: tomorrow }] });
    const first = await record(items);
    const again = await record(items, { outletName: 'Hoops Aggregator' });
    const anomaly = { ...NO_COUNT, itemsRead: 1, dateAnomalies: 1 };
    expect(first.counters).toStrictEqual({ ...anomaly, newArticles: 1 });
    expect(again.counters).toStrictEqual({ ...anomaly, duplicates: 1 });
  });

  it('[COL-31] [COL-48] counts an article that two sources offer in one run as new for the first source only', async () => {
    const archive = await itemsOf(fixtures.feeds.archive);
    const items = archive.slice(0, 1);
    const first = await record(items, { outletName: 'Lakeshore Daily' });
    const second = await record(items, { outletName: 'Hoops Aggregator' }, first.run);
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

  it('[COL-34] [COL-48] counts an item whose link a deduplication trace holds as a duplicate, and stores nothing of it', async () => {
    const link = 'https://bayside.example.test/a/erased';
    const erased = new Date(AT - DAY_MS);
    const trace = {
      linkSha256: linkDigest(link),
      firstCollectedAt: erased,
      articleDeletedAt: erased,
    };
    await db.insert(dedupTraces).values(trace);
    const item = { link, title: 'Bayside story erased since', published: '2026-11-20T21:00:00Z' };
    const { counters } = await record(await itemsOf({ items: [item] }));
    expect(counters).toStrictEqual({ ...NO_COUNT, itemsRead: 1, duplicates: 1 });
    expect(await stored()).toStrictEqual([]);
  });

  it('cuts a stripped title to 500 characters', async () => {
    const title = `<i>${'Ridgeway '.repeat(80)}</i>`;
    const link = 'https://ridgeway.example.test/a/long';
    await record(await itemsOf({ items: [{ link, title, published: '2026-11-20T21:00:00Z' }] }));
    const [article] = await stored();
    expect(article?.title).toBe(`${'Ridgeway '.repeat(55)}Ridge`);
  });
});
