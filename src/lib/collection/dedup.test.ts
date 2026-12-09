import { createHash } from 'node:crypto';

import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  articles,
  articleSightings,
  createTestDatabase,
  dedupTraces,
  parameterOverrides,
  pressSourceDailyCounts,
} from '@/lib/db';
import { getParams } from '@/lib/params';
import { DATABASE_TEST_TIMEOUT_MS, insertCollectionRun, insertPressSource } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { linkDigest, recordItem } from './dedup';

import type { CollectedItem, ItemOutcome, ItemRead } from './dedup';
import type { ArticleRow, PressSourceRow } from './types';
import type { Database } from '@/lib/db';

const HOUR_MS = 3_600_000;
// 27 November 2026, 02:00 UTC: still the 26th in New York (UTC-5), already the 27th in Paris.
const NOW_MS = Date.UTC(2026, 10, 27, 2);
const at = (ms: number) => new Date(ms);
const PUBLISHED_MS = NOW_MS - 3 * HOUR_MS;
const SIX_HOURS_MS = 6 * HOUR_MS;
const LINK = 'https://news.example.test/stories/record-night';
const TITLE = 'Harbor City guard sets a franchise record';
const MEDIA = 'Harbor City Hoops Daily';
const AGGREGATOR = 'Courtside Wire Roundup';
const OTHER_OUTLET = 'Bayside Courtside Report';
// The default length of an excerpt, collection.excerptMaxLength (H-COL-03).
const EXCERPT_LENGTH = 500;
// 2,000 characters of feed text, single-spaced (CA-COL-14).
const LONG_TEXT = 'The guard scored 41 points in a road win. '.repeat(48).slice(0, 2000);

/** A checked and dated item of a feed, published three hours before the read. */
const feedItem = (overrides: Partial<CollectedItem> = {}): CollectedItem => ({
  identifier: null,
  link: LINK,
  title: TITLE,
  originOutlet: null,
  excerpt: null,
  language: 'en',
  retained: { at: toEpochMs(PUBLISHED_MS), precision: 'exact' },
  ...overrides,
});

/** The digest that a deduplication trace keeps of a cleaned link (COL-34). */
const digest = (link: string): Uint8Array => createHash('sha256').update(link).digest();

describe('the deduplication of collected items', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let media: PressSourceRow;
  let aggregator: PressSourceRow;
  let runId: number;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    const restoreClock = installFakeClock(fixedClock(toEpochMs(NOW_MS)));
    media = await insertPressSource(db, { overrides: { outletName: MEDIA } });
    aggregator = await insertPressSource(db, { overrides: { outletName: AGGREGATOR } });
    const run = await insertCollectionRun(db);
    runId = run.id;
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  /** Gives `key` the owner's value `value`, as a saved setting does. */
  async function setOwnerValue(
    key: typeof parameterOverrides.$inferInsert.parameterKey,
    value: unknown,
  ): Promise<void> {
    await db.insert(parameterOverrides).values({ parameterKey: key, value });
  }

  /** Records `item` as a read of `source` at `collectedAt` finds it, in a transaction. */
  async function record(
    item: CollectedItem,
    source: PressSourceRow = media,
    collectedAt: number = NOW_MS,
  ): Promise<ItemOutcome> {
    const read: ItemRead = {
      source,
      taskRunId: runId,
      collectedAt: toEpochMs(collectedAt),
      params: await getParams(db),
    };
    return db.transaction(async (tx) => recordItem(tx, item, read));
  }

  const storedArticles = () => db.select().from(articles).orderBy(asc(articles.id));
  /** What `pick` reads of each stored article, oldest first. */
  async function stored(pick: (row: ArticleRow) => unknown): Promise<unknown[]> {
    const rows = await storedArticles();
    return rows.map((row) => pick(row));
  }
  const sightings = () =>
    db
      .select({
        articleId: articleSightings.articleId,
        pressSourceId: articleSightings.pressSourceId,
        feedItemId: articleSightings.feedItemId,
        firstSeenAt: articleSightings.firstSeenAt,
      })
      .from(articleSightings)
      .orderBy(asc(articleSightings.id));
  const dailyCounts = () =>
    db
      .select({
        pressSourceId: pressSourceDailyCounts.pressSourceId,
        collectedOn: pressSourceDailyCounts.collectedOn,
        newArticles: pressSourceDailyCounts.newArticles,
        prefilterKept: pressSourceDailyCounts.prefilterKept,
        exactlyDated: pressSourceDailyCounts.exactlyDated,
      })
      .from(pressSourceDailyCounts)
      .orderBy(asc(pressSourceDailyCounts.collectedOn));

  describe('links', () => {
    it('[COL-28] [CA-COL-26] [COL-30] stores two items whose links differ only by ad-tracking parameters as one article with the cleaned link', async () => {
      const first = await record(
        feedItem({ link: `${LINK}?utm_source=feed&id=7&UTM_Medium=rss#comments`, title: 'One' }),
      );
      const tracked = [
        `${LINK}?id=7&fbclid=abc`,
        `${LINK}?GCLID=abc&id=7`,
        `${LINK}?id=7&mc_cid=abc&Mc_Eid=def`,
        `${LINK}?Utm_Campaign=x&id=7`,
      ];
      const others = [];
      for (const [index, link] of tracked.entries()) {
        const title = `Other title ${String(index)}`;
        others.push(await record(feedItem({ link, title })));
      }

      const rows = await storedArticles();
      expect(rows.map((row) => [row.title, row.link])).toStrictEqual([['One', `${LINK}?id=7`]]);
      expect(first).toStrictEqual({ kind: 'new', articleId: rows[0]?.id });
      expect(others).toStrictEqual(tracked.map(() => ({ kind: 'known', articleId: rows[0]?.id })));
    });

    it('[COL-28] [COL-30] keeps apart two links that differ by any other parameter', async () => {
      const outcomes = [
        await record(feedItem({ link: `${LINK}?id=7`, title: 'First' })),
        await record(feedItem({ link: `${LINK}?id=8`, title: 'Second' })),
        await record(feedItem({ link: `${LINK}?id=7&page=2`, title: 'Third' })),
        await record(feedItem({ link: `${LINK}?utm=1`, title: 'Fourth' })),
      ];

      expect(outcomes.map((outcome) => outcome.kind)).toStrictEqual(['new', 'new', 'new', 'new']);
      expect(await stored((row) => row.link)).toStrictEqual([
        `${LINK}?id=7`,
        `${LINK}?id=8`,
        `${LINK}?id=7&page=2`,
        `${LINK}?utm=1`,
      ]);
    });

    it('[COL-28] stores a link whose query holds only ad-tracking and empty parameters without its question mark', async () => {
      await record(feedItem({ link: `${LINK}?utm_source=feed&` }));

      expect(await stored((row) => row.link)).toStrictEqual([LINK]);
    });
  });

  describe('feed identifiers', () => {
    it('[COL-30] [CL-COL-01] takes an item for a known article when its source saw that article with the same identifier', async () => {
      const first = await record(feedItem({ identifier: 'urn:item:7' }));
      const second = await record(
        feedItem({ identifier: 'urn:item:7', link: `${LINK}-updated`, title: 'A new title' }),
      );

      expect(second).toStrictEqual({ ...first, kind: 'known' });
      expect(await storedArticles()).toHaveLength(1);
    });

    it('[COL-30] [CL-COL-01] compares identifiers exactly and only within one source', async () => {
      await record(feedItem({ identifier: 'urn:item:7' }));
      const outcomes = [
        await record(feedItem({ identifier: 'URN:ITEM:7', link: `${LINK}-2`, title: 'Second' })),
        await record(
          feedItem({ identifier: 'urn:item:7', link: `${LINK}-3`, title: 'Third' }),
          aggregator,
        ),
      ];

      expect(outcomes.map((outcome) => outcome.kind)).toStrictEqual(['new', 'new']);
    });
  });

  describe('titles', () => {
    it('[COL-30] takes the same outlet with the same title, ignoring case, accents and punctuation, within the window for a known article', async () => {
      const first = await record(feedItem({ title: 'Le meneur Étienne bat le record !' }));
      const earlier = await record(
        feedItem({
          link: `${LINK}-a`,
          title: 'LE MENEUR ETIENNE BAT LE RECORD',
          retained: { at: toEpochMs(PUBLISHED_MS - SIX_HOURS_MS + 1), precision: 'exact' },
        }),
      );
      const later = await record(
        feedItem({
          link: `${LINK}-b`,
          title: 'Le  meneur, Étienne, bat le record.',
          retained: { at: toEpochMs(PUBLISHED_MS + SIX_HOURS_MS - 1), precision: 'approximate' },
        }),
        media,
        NOW_MS + SIX_HOURS_MS,
      );

      const known = { ...first, kind: 'known' };
      expect([earlier, later]).toStrictEqual([known, known]);
      expect(await storedArticles()).toHaveLength(1);
    });

    it('[COL-30] keeps apart the same title six hours or more apart, a daily title 24 hours apart, and another title', async () => {
      await record(feedItem({ title: 'Morning shootaround notes' }));
      const outcomes = [
        await record(
          feedItem({
            link: `${LINK}-a`,
            title: 'Morning shootaround notes',
            retained: { at: toEpochMs(PUBLISHED_MS - SIX_HOURS_MS), precision: 'exact' },
          }),
        ),
        await record(
          feedItem({
            link: `${LINK}-b`,
            title: 'Morning shootaround notes',
            retained: { at: toEpochMs(PUBLISHED_MS + SIX_HOURS_MS), precision: 'exact' },
          }),
          media,
          NOW_MS + SIX_HOURS_MS,
        ),
        await record(
          feedItem({
            link: `${LINK}-c`,
            title: 'Morning shootaround notes',
            retained: { at: toEpochMs(PUBLISHED_MS + 4 * SIX_HOURS_MS), precision: 'exact' },
          }),
          media,
          NOW_MS + 4 * SIX_HOURS_MS,
        ),
        await record(feedItem({ link: `${LINK}-d`, title: 'Evening shootaround notes' })),
      ];

      expect(outcomes.map((outcome) => outcome.kind)).toStrictEqual(['new', 'new', 'new', 'new']);
    });

    it('[COL-30] takes the article whose retained instant is nearest when several of the same title are within the window', async () => {
      const farther = await record(
        feedItem({
          link: `${LINK}-a`,
          retained: { at: toEpochMs(PUBLISHED_MS - 5 * HOUR_MS), precision: 'exact' },
        }),
      );
      const nearer = await record(
        feedItem({
          link: `${LINK}-b`,
          retained: { at: toEpochMs(PUBLISHED_MS + 2 * HOUR_MS), precision: 'exact' },
        }),
      );
      const outcome = await record(feedItem({ link: `${LINK}-c` }));

      expect([farther.kind, nearer.kind]).toStrictEqual(['new', 'new']);
      expect(outcome).toStrictEqual({ ...nearer, kind: 'known' });
    });

    it('[COL-30] reads the window from collection.titleDedupWindowHours', async () => {
      await setOwnerValue('collection.titleDedupWindowHours', 2);
      await record(feedItem());
      const outcome = await record(
        feedItem({
          link: `${LINK}-a`,
          retained: { at: toEpochMs(PUBLISHED_MS - 2 * HOUR_MS), precision: 'exact' },
        }),
      );

      expect(outcome.kind).toBe('new');
    });

    it('[COL-30] never takes an item whose title key is empty for a known article by its title', async () => {
      const first = await record(feedItem({ title: '!!!', identifier: 'urn:item:9' }));
      const second = await record(feedItem({ link: `${LINK}-2`, title: '???' }));

      expect([first.kind, second.kind]).toStrictEqual(['new', 'new']);
      expect(await stored((row) => row.titleKey)).toStrictEqual(['', '']);
      const byLink = await record(feedItem({ link: `${LINK}?utm_source=feed`, title: '...' }));
      const byIdentifier = await record(
        feedItem({ link: `${LINK}-3`, title: '?!', identifier: 'urn:item:9' }),
      );
      const known = { ...first, kind: 'known' };
      expect([byLink, byIdentifier]).toStrictEqual([known, known]);
      expect(await storedArticles()).toHaveLength(2);
    });
  });

  describe('deduplication traces', () => {
    it('[COL-30] [COL-34] stores no item whose cleaned link a deduplication trace holds', async () => {
      await db
        .insert(dedupTraces)
        .values([
          { linkSha256: digest(LINK), firstCollectedAt: at(NOW_MS), articleDeletedAt: at(NOW_MS) },
        ]);

      const outcome = await record(feedItem({ link: `${LINK}?utm_source=feed` }));

      expect(outcome).toStrictEqual({ kind: 'traced' });
      expect(await storedArticles()).toStrictEqual([]);
      expect(await sightings()).toStrictEqual([]);
      expect(await dailyCounts()).toStrictEqual([]);
    });

    it('[COL-34] stores an item whose link no trace holds', async () => {
      await db.insert(dedupTraces).values({
        linkSha256: digest(`${LINK}-other`),
        firstCollectedAt: at(NOW_MS),
        articleDeletedAt: at(NOW_MS),
      });

      const outcome = await record(feedItem());

      expect(outcome.kind).toBe('new');
    });
  });

  describe('several sources and outlets', () => {
    it('[COL-31] [CA-COL-10] [COL-23] adds a sighting to an article seen in a second source and changes nothing else of it', async () => {
      await record(feedItem({ identifier: 'media-7', excerpt: 'The first excerpt' }));
      const [before] = await storedArticles();
      const later = NOW_MS + HOUR_MS;

      const outcome = await record(
        feedItem({
          identifier: 'wire-31',
          link: `${LINK}?utm_source=aggregator`,
          title: 'Harbor City guard breaks the record',
          originOutlet: OTHER_OUTLET,
          excerpt: 'Another excerpt',
          language: 'fr',
          retained: { at: toEpochMs(PUBLISHED_MS + HOUR_MS), precision: 'approximate' },
        }),
        aggregator,
        later,
      );
      await record(feedItem({ identifier: 'media-7' }), media, later);

      expect(outcome).toStrictEqual({ kind: 'known', articleId: before?.id });
      expect(await storedArticles()).toStrictEqual([before]);
      expect(await sightings()).toStrictEqual([
        {
          articleId: before?.id,
          pressSourceId: media.id,
          feedItemId: 'media-7',
          firstSeenAt: at(NOW_MS),
        },
        {
          articleId: before?.id,
          pressSourceId: aggregator.id,
          feedItemId: 'wire-31',
          firstSeenAt: at(later),
        },
      ]);
    });

    it('[COL-31] [CA-COL-10] finds the article of the origin outlet that an aggregator names by its title', async () => {
      await record(feedItem());

      const outcome = await record(
        feedItem({ link: 'https://wire.example.test/r/991', originOutlet: MEDIA }),
        aggregator,
      );

      expect(outcome.kind).toBe('known');
      const rows = await sightings();
      expect(rows.map((row) => row.pressSourceId)).toStrictEqual([media.id, aggregator.id]);
    });

    it('[COL-32] [CA-COL-11] stores the same wire story from two outlets as two articles', async () => {
      const other = await insertPressSource(db, { overrides: { outletName: OTHER_OUTLET } });

      await record(feedItem());
      await record(feedItem({ link: 'https://bayside.example.test/wire/record-night' }), other);

      expect(await stored((row) => [row.outletName, row.title])).toStrictEqual([
        [MEDIA, TITLE],
        [OTHER_OUTLET, TITLE],
      ]);
    });

    it('[COL-06] keeps the origin outlet of an aggregator item when the feed gives it, else the source name', async () => {
      await record(feedItem({ originOutlet: OTHER_OUTLET }), aggregator);
      await record(feedItem({ link: `${LINK}-2`, title: 'Second' }), aggregator);

      expect(await stored((row) => row.outletName)).toStrictEqual([OTHER_OUTLET, AGGREGATOR]);
    });
  });

  describe('storage', () => {
    it('[COL-25] [COL-26] [COL-27] [CA-COL-14] stores a new article with the minimum alone and its excerpt cut to 500 characters without markup', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch');
      const outcome = await record(
        feedItem({
          identifier: 'media-7',
          link: `${LINK}?utm_source=feed`,
          language: 'fr',
          excerpt: `<p><img src="https://img.example.test/guard.jpg" alt="The guard"> ${LONG_TEXT}</p>`,
        }),
      );

      const rows = await storedArticles();
      expect(rows).toStrictEqual([
        {
          id: rows[0]?.id,
          title: TITLE,
          titleKey: 'harbor city guard sets a franchise record',
          outletName: MEDIA,
          link: LINK,
          retainedPublishedAt: at(PUBLISHED_MS),
          retainedPublishedAtPrecision: 'exact',
          firstCollectedAt: at(NOW_MS),
          language: 'fr',
          excerpt: LONG_TEXT.slice(0, EXCERPT_LENGTH),
          processingStatus: 'to_analyze',
          notRelevantReasons: [],
          retentionClockStartedAt: null,
          firstPressSourceId: media.id,
          firstTaskRunId: runId,
          rowVersion: 1,
        },
      ]);
      expect(outcome).toStrictEqual({ kind: 'new', articleId: rows[0]?.id });
      expect(await sightings()).toStrictEqual([
        {
          articleId: rows[0]?.id,
          pressSourceId: media.id,
          feedItemId: 'media-7',
          firstSeenAt: at(NOW_MS),
        },
      ]);
      expect(fetchSpy).not.toHaveBeenCalled();
      fetchSpy.mockRestore();
    });

    it('[COL-27] cuts the excerpt to collection.excerptMaxLength and keeps the title alone when the feed gives none', async () => {
      await setOwnerValue('collection.excerptMaxLength', 100);
      await record(feedItem({ excerpt: LONG_TEXT }));
      await record(feedItem({ link: `${LINK}-2`, title: 'Second' }));

      expect(await stored((row) => row.excerpt)).toStrictEqual([LONG_TEXT.slice(0, 100), null]);
    });

    it('[COL-33] [CL-COL-21] counts each new article for its first source on the owner day, and a known item not at all', async () => {
      await setOwnerValue('display.timeZone', 'America/New_York');
      await record(feedItem());
      await record(feedItem({ link: `${LINK}?utm_source=feed`, title: 'Known' }));
      await record(
        feedItem({
          link: `${LINK}-2`,
          title: 'Second',
          retained: { at: toEpochMs(PUBLISHED_MS), precision: 'approximate' },
        }),
      );
      await record(feedItem({ link: `${LINK}-3`, title: 'Third' }));
      await record(feedItem(), aggregator);
      await record(feedItem({ link: `${LINK}-4`, title: 'Next day' }), media, NOW_MS + 5 * HOUR_MS);

      expect(
        await stored((row) => [row.processingStatus, row.retainedPublishedAtPrecision]),
      ).toStrictEqual([
        ['to_analyze', 'exact'],
        ['to_analyze', 'approximate'],
        ['to_analyze', 'exact'],
        ['to_analyze', 'exact'],
      ]);
      expect(await dailyCounts()).toStrictEqual([
        {
          pressSourceId: media.id,
          collectedOn: '2026-11-26',
          newArticles: 3,
          prefilterKept: 0,
          exactlyDated: 2,
        },
        {
          pressSourceId: media.id,
          collectedOn: '2026-11-27',
          newArticles: 1,
          prefilterKept: 0,
          exactlyDated: 1,
        },
      ]);
    });

    it('[COL-33] [CL-COL-21] counts a day whose first new article is approximately dated with no exactly dated article, nor an undated one', async () => {
      await record(
        feedItem({ retained: { at: toEpochMs(PUBLISHED_MS), precision: 'approximate' } }),
      );
      const firstDay = await dailyCounts();
      await record(
        feedItem({
          link: `${LINK}-3`,
          title: 'Third',
          retained: { at: toEpochMs(PUBLISHED_MS), precision: 'none' },
        }),
      );
      await record(feedItem({ link: `${LINK}-2`, title: 'Second' }));

      const day = { pressSourceId: media.id, collectedOn: '2026-11-27', prefilterKept: 0 };
      expect(firstDay).toStrictEqual([{ ...day, newArticles: 1, exactlyDated: 0 }]);
      expect(await dailyCounts()).toStrictEqual([{ ...day, newArticles: 3, exactlyDated: 1 }]);
    });

    it('[COL-27] stores the replacement character for a null character reference, which Postgres refuses', async () => {
      const outcome = await record(feedItem({ excerpt: 'a&#0;b &#x0;c' }));

      expect(outcome.kind).toBe('new');
      expect(await stored((row) => row.excerpt)).toStrictEqual(['a\u{FFFD}b \u{FFFD}c']);
    });

    it('[CL-COL-21] keeps the prefilter count of the day when it counts a new article', async () => {
      await record(feedItem());
      await db
        .update(pressSourceDailyCounts)
        .set({ prefilterKept: 1 })
        .where(eq(pressSourceDailyCounts.pressSourceId, media.id));
      await record(feedItem({ link: `${LINK}-2`, title: 'Second' }));

      expect(await dailyCounts()).toStrictEqual([
        {
          pressSourceId: media.id,
          collectedOn: '2026-11-27',
          newArticles: 2,
          prefilterKept: 1,
          exactlyDated: 2,
        },
      ]);
    });
  });
});

describe('the digest of a cleaned link', () => {
  it('[COL-34] is the SHA-256 of the link, as a plain byte array', () => {
    const vector = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';

    expect(linkDigest('abc')).toStrictEqual(new Uint8Array(Buffer.from(vector, 'hex')));
  });
});
