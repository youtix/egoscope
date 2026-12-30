import { createHash, randomUUID } from 'node:crypto';

import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  articles,
  articleSightings,
  collectionSourceReads,
  createTestDatabase,
  incidents,
  journalEntries,
} from '@/lib/db';
import { getParams } from '@/lib/params';
import { fakePressFeeds } from '@/lib/press-feeds';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertArticle,
  insertCollectionRun,
  insertPressSource,
  insertSighting,
} from '@/lib/testing';
import { fixedClock, installFakeClock, now, toEpochMs } from '@/lib/time';

import { checkItem } from './dating';
import { recordItem } from './dedup';
import {
  isStorableLink,
  storableIdentifier,
  storableOutlet,
  storableTitleKey,
} from './item-limits';

import type { CollectedItem } from './dedup';
import type { PressSourceRow } from './types';
import type { Database } from '@/lib/db';
import type { FakeItem } from '@/lib/press-feeds';
import type { FixedClock } from '@/lib/time';

// An on-demand run asked in a test starts no pass of its own.
vi.mock(import('next/server'), () => ({ after: vi.fn() }));

const PROCESS_FAKE = Symbol.for('egoscope.press-feeds.fake');
const AT = toEpochMs(Date.UTC(2026, 10, 20, 22));
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const LINK_START = 'https://bayside.example.test/a/';
const INCOMPLETE = { ok: false, error: { kind: 'incomplete' } };

/**
 * `length` characters that do not compress, so that an index holds them whole: the digests
 * of a counter, written in `encoding`.
 */
function noise(length: number, encoding: 'base64url' | 'hex' = 'base64url'): string {
  // A digest is written in 43 characters or more.
  const digests = Array.from({ length: Math.ceil(length / 43) }, (_, counter) =>
    createHash('sha256').update(String(counter)).digest(encoding),
  );
  return digests.join('').slice(0, length);
}

/** A link of `bytes` bytes, in ASCII as the reader gives them. */
const linkOf = (bytes: number): string => LINK_START + noise(bytes - LINK_START.length);

/** `start`, then letters of two bytes, one of one byte at most, up to `bytes` bytes. */
function accented(bytes: number, start = ''): string {
  const rest = bytes - Buffer.byteLength(start);
  return start + 'é'.repeat(Math.floor(rest / 2)) + 'a'.repeat(rest % 2);
}

/** An item of an hour ago whose link, identifier, origin outlet and title are at their bounds. */
const widestItem = (overrides: Partial<CollectedItem> = {}): CollectedItem => ({
  identifier: noise(2600),
  link: linkOf(2600),
  title: noise(2000, 'hex'),
  originOutlet: noise(600),
  excerpt: null,
  language: 'en',
  retained: { at: toEpochMs(AT - HOUR_MS), precision: 'exact' },
  ...overrides,
});

/** The refusal of Postgres for an index row of 2,712 bytes in `index`, over its 2,704. */
const tooLargeFor = (index: string) => ({
  cause: {
    code: '54000',
    message: `index row size 2712 exceeds btree version 4 maximum 2704 for index "${index}"`,
  },
});

/** An ordinary item of the feed of `name`, published at `at`. */
const story = (name: string, at: number) => ({
  link: `https://${name}.example.test/a/${String(at)}`,
  title: `${name} story of ${new Date(at).toISOString()}`,
  published: new Date(at).toISOString(),
});

/** What a successful read holds: its items read, new articles, duplicates and incomplete items. */
const counted = ([itemsRead, newArticles, duplicates, incomplete]: readonly number[]) => ({
  outcome: 'success',
  itemsRead,
  newArticles,
  duplicates,
  incomplete,
});

/** An item as `checkItem` reads it, in the language it declares. */
const declared = (link: string, language: string | null = null) => ({
  link,
  title: 'Bayside guard sits out',
  language,
});

describe('the longest texts of a feed item', () => {
  it('[COL-18] [COL-28] stores a link of 2,600 bytes once cleaned and none of 2,601, counted in bytes and not in characters', () => {
    expect(isStorableLink(linkOf(2600))).toBe(true);
    expect(isStorableLink(linkOf(2601))).toBe(false);
    expect(isStorableLink(accented(2600, LINK_START))).toBe(true);
    expect(isStorableLink(accented(2601, LINK_START))).toBe(false);
    expect(isStorableLink(`${linkOf(2600)}?utm_source=courtside-wire&fbclid=a1`)).toBe(true);
  });

  it('[COL-30] [CL-COL-01] keeps an identifier of 2,600 bytes and none of 2,601, counted in bytes and not in characters', () => {
    expect(storableIdentifier(noise(2600))).toBe(noise(2600));
    expect(storableIdentifier(noise(2601))).toBeNull();
    expect(storableIdentifier(accented(2600))).toBe(accented(2600));
    expect(storableIdentifier(accented(2601))).toBeNull();
    expect(storableIdentifier(null)).toBeNull();
  });

  it('[COL-06] [COL-30] keeps an origin outlet of 600 bytes and none of 601, counted in bytes and not in characters', () => {
    expect(storableOutlet(noise(600))).toBe(noise(600));
    expect(storableOutlet(noise(601))).toBeNull();
    expect(storableOutlet(accented(600))).toBe(accented(600));
    expect(storableOutlet(accented(601))).toBeNull();
    expect(storableOutlet(null)).toBeNull();
  });

  it('[COL-30] [CL-COL-25] keeps a title key of 2,000 bytes and empties one of 2,001, counted in bytes and not in characters', () => {
    // 500 characters of 4 bytes each.
    const widest = '\u{20000}'.repeat(500);
    expect(storableTitleKey(noise(2000, 'hex'))).toBe(noise(2000, 'hex'));
    expect(storableTitleKey(noise(2001, 'hex'))).toBe('');
    expect(storableTitleKey(widest)).toBe(widest);
    expect(storableTitleKey(`${widest}a`)).toBe('');
  });

  it('[COL-18] [COL-28] takes an item whose cleaned link takes more than 2,600 bytes as incomplete, before its language', () => {
    const [widest, tooLong] = [linkOf(2600), linkOf(2601)];
    const english = { ok: true, language: 'en' };
    const tracked = declared(`${widest}?utm_source=courtside-wire`);

    expect(checkItem(declared(widest), 'en')).toStrictEqual(english);
    expect(checkItem(tracked, 'en')).toStrictEqual(english);
    expect(checkItem(declared(tooLong), 'en')).toStrictEqual(INCOMPLETE);
    expect(checkItem(declared(tooLong, 'es'), 'en')).toStrictEqual(INCOMPLETE);
  });
});

describe('the stored texts of an item', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let source: PressSourceRow;

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(AT)));
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
    source = await insertPressSource(db);
  }, DATABASE_TEST_TIMEOUT_MS);

  /** Records `item` as a read of the source found it, in a transaction of its own. */
  async function record(item: CollectedItem) {
    const read = { source, taskRunId: null, collectedAt: AT, params: await getParams(db) };
    return db.transaction(async (tx) => recordItem(tx, item, read));
  }

  /** What the articles hold of their items, in the order of their storage. */
  const stored = async () =>
    db
      .select({
        link: articles.link,
        outletName: articles.outletName,
        titleKey: articles.titleKey,
        identifier: articleSightings.feedItemId,
      })
      .from(articles)
      .innerJoin(articleSightings, eq(articleSightings.articleId, articles.id))
      .orderBy(asc(articles.id));

  /** Writes an article of the source under `link`, directly. */
  const withLink = async (link: string) =>
    insertArticle(db, { pressSourceId: source.id, overrides: { link } });

  it('[COL-28] stores an article whose link takes 2,692 bytes, and the database refuses one of 2,693', async () => {
    await expect(withLink(linkOf(2692))).resolves.toMatchObject({ link: linkOf(2692) });
    await expect(withLink(linkOf(2693))).rejects.toMatchObject(tooLargeFor('articles_link_uq'));
  });

  it('[CL-COL-01] stores a sighting whose identifier takes 2,688 bytes, and the database refuses one of 2,689', async () => {
    const other = await insertPressSource(db);
    const sighted = async (feedItemId: string) => {
      const article = await insertArticle(db, { pressSourceId: source.id });
      const sighting = { articleId: article.id, pressSourceId: other.id };
      return insertSighting(db, { ...sighting, overrides: { feedItemId } });
    };

    await expect(sighted(noise(2688))).resolves.toMatchObject({ feedItemId: noise(2688) });
    await expect(sighted(noise(2689))).rejects.toMatchObject(
      tooLargeFor('article_sightings_item_uq'),
    );
  });

  it('[COL-06] [COL-30] [CL-COL-01] [CL-COL-25] stores as they are a link, an identifier, an origin outlet and a title key each exactly at their bound', async () => {
    const item = widestItem();

    await expect(record(item)).resolves.toMatchObject({ kind: 'new' });
    const rows = await stored();
    expect(rows).toStrictEqual([
      { link: item.link, outletName: noise(600), titleKey: item.title, identifier: noise(2600) },
    ]);
    expect(Buffer.byteLength(rows[0]?.titleKey ?? '')).toBe(2000);
  });

  it('[COL-06] [COL-30] [CL-COL-01] [CL-COL-25] stores an item one byte past three bounds without its identifier, under the source’s name and without a title key', async () => {
    const item = widestItem({
      identifier: noise(2601),
      originOutlet: noise(601),
      title: noise(2001, 'hex'),
    });

    await expect(record(item)).resolves.toMatchObject({ kind: 'new' });
    expect(await stored()).toStrictEqual([
      { link: item.link, outletName: source.outletName, titleKey: '', identifier: null },
    ]);
  });

  it('[COL-30] [CL-COL-25] keeps two items of one outlet as two articles when their same title has a key past its bound', async () => {
    const item = widestItem({ identifier: null, title: noise(2001, 'hex') });

    await expect(record(item)).resolves.toMatchObject({ kind: 'new' });
    await expect(record({ ...item, link: `${LINK_START}second` })).resolves.toMatchObject({
      kind: 'new',
    });
    expect(await stored()).toHaveLength(2);
  });

  it('[COL-30] [CL-COL-01] knows an item stored without its identifier by its link when it is offered again', async () => {
    const item = widestItem({ identifier: noise(2601) });

    const first = await record(item);

    expect(first.kind).toBe('new');
    await expect(record(item)).resolves.toStrictEqual({ ...first, kind: 'known' });
    expect(await stored()).toHaveLength(1);
  });
});

describe('a run over an item with an oversized text', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let clock: FixedClock;

  beforeEach(async () => {
    vi.stubGlobal(PROCESS_FAKE, undefined);
    clock = fixedClock(AT);
    onTestFinished(installFakeClock(clock));
    vi.resetModules();
    vi.stubEnv('EGOSCOPE_FAKES', 'press-feeds');
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
  }, DATABASE_TEST_TIMEOUT_MS);

  /** An active source of `name`, its feed serving `items`. */
  async function publish(name: string, items: readonly FakeItem[]) {
    const feedUrl = `https://${name}.example.test/feed.xml`;
    fakePressFeeds().publish(feedUrl, { items });
    return insertPressSource(db, { overrides: { feedUrl, outletName: `${name} courtside` } });
  }

  /** One run of one chunk, its own pass; gives its answer. */
  async function collect() {
    const { runCollection } = await import('./run');
    const at = new Date(now());
    const passId = randomUUID();
    const run = await insertCollectionRun(db, {
      overrides: { passId, startedAt: at, dueAt: at },
    });
    const { signal } = new AbortController();
    const chunk = { runId: run.id, passId, cursor: null, endsAt: toEpochMs(now() + DAY_MS) };
    return runCollection(db, { ...chunk, signal });
  }

  /** The counters of each read, in the order of the reads. */
  const reads = async () =>
    db
      .select({
        outcome: collectionSourceReads.outcome,
        itemsRead: collectionSourceReads.itemsRead,
        newArticles: collectionSourceReads.newArticles,
        duplicates: collectionSourceReads.duplicates,
        incomplete: collectionSourceReads.incomplete,
      })
      .from(collectionSourceReads)
      .orderBy(asc(collectionSourceReads.id));

  /**
   * Runs twice over a first source that offers an item with `oversized` and an ordinary one,
   * and a second source that offers one item: what each run answers, and the reads.
   */
  async function collectTwice(oversized: FakeItem) {
    const first = await publish('bayside', [
      { ...story('bayside', AT - 2 * HOUR_MS), ...oversized },
      story('bayside', AT - HOUR_MS),
    ]);
    await publish('lakeshore', [story('lakeshore', AT - HOUR_MS)]);

    const answer = await collect();
    clock.advance(HOUR_MS);
    const nextAnswer = await collect();

    const done = { kind: 'done', result: 'succeeded' };
    expect([answer, nextAnswer]).toStrictEqual([done, done]);
    expect(await db.select().from(journalEntries)).toStrictEqual([]);
    expect(await db.select().from(incidents)).toStrictEqual([]);
    const outlets = await db
      .select({ outletName: articles.outletName })
      .from(articles)
      .where(eq(articles.firstPressSourceId, first.id))
      .orderBy(asc(articles.id));
    return { reads: await reads(), outlets: outlets.map(({ outletName }) => outletName) };
  }

  it('[COL-13] [COL-18] [COL-48] counts an item whose link takes 3,000 bytes as incomplete at each run, stores no article of it and reads the next source', async () => {
    const collected = await collectTwice({ link: linkOf(3000) });

    expect(collected).toStrictEqual({
      reads: [
        counted([2, 1, 0, 1]),
        counted([1, 1, 0, 0]),
        counted([2, 0, 1, 1]),
        counted([1, 0, 1, 0]),
      ],
      outlets: ['bayside courtside'],
    });
  });

  it('[COL-13] [CL-COL-01] [COL-48] stores an item whose identifier takes 3,000 bytes, counts it a duplicate at the next run and reads the next source', async () => {
    const collected = await collectTwice({ identifier: noise(3000) });

    expect(collected).toStrictEqual({
      reads: [
        counted([2, 2, 0, 0]),
        counted([1, 1, 0, 0]),
        counted([2, 0, 2, 0]),
        counted([1, 0, 1, 0]),
      ],
      outlets: ['bayside courtside', 'bayside courtside'],
    });
  });

  it('[COL-06] [COL-13] [COL-48] stores an item whose origin outlet takes 3,000 bytes under its source’s name and reads the next source', async () => {
    const collected = await collectTwice({ originOutlet: noise(3000) });

    expect(collected).toStrictEqual({
      reads: [
        counted([2, 2, 0, 0]),
        counted([1, 1, 0, 0]),
        counted([2, 0, 2, 0]),
        counted([1, 0, 1, 0]),
      ],
      outlets: ['bayside courtside', 'bayside courtside'],
    });
  });
});
