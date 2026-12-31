import { createHash } from 'node:crypto';

import { asc, count, eq, sql, TransactionRollbackError } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  articleAttachments,
  articleParts,
  articles,
  classificationFacts,
  classificationResults,
  createTestDatabase,
  dedupTraces,
  journalEntries,
} from '@/lib/db';
import { getParams, setParam } from '@/lib/params';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertArticle,
  insertCollectionRun,
  insertDetectedEvent,
  insertEventType,
  insertPlayer,
  insertPressSource,
  leaguePlayerId,
  MEDIA_STORM,
} from '@/lib/testing';
import { toEpochMs } from '@/lib/time';

import { recordItem } from './dedup';
import { purgeExpired } from './purge';

import type { CollectedItem, ItemRead } from './dedup';
import type { Database } from '@/lib/db';
import type { OverridableKey, ParamChange } from '@/lib/params';

const DAY_MS = 86_400_000;
// One more than the traces of three parameters each that one statement can bind (65,535).
const MORE_THAN_ONE_INSERT_HOLDS = 21_846;
// The articles that one insert of the test writes, far below the same limit.
const ARTICLES_PER_INSERT = 2000;
// 9 December 2026, 03:00 UTC: still 8 December in New York, the owner's zone below.
const NOW_MS = Date.UTC(2026, 11, 9, 3);
const NOW = toEpochMs(NOW_MS);
const PLAYER = leaguePlayerId('p01');
const OTHER_PLAYER = leaguePlayerId('p02');
const PROPOSAL = 'courtside-feud';
const EXCERPT = 'The guard scored 41 points in a road win.';
const NOT_RELEVANT = {
  processingStatus: 'not_relevant',
  notRelevantReasons: ['below_threshold'],
} satisfies Partial<typeof articles.$inferInsert>;
const NOTHING = {
  articleCount: 0,
  excerptCount: 0,
  traceCount: 0,
  sourceReadCount: 0,
  dailyCountCount: 0,
} as const;
const PART_STATES = {
  pending: {
    status: 'pending',
    queueEntryKind: 'first_classification',
    queuedAt: new Date(NOW_MS),
  },
  classified: { status: 'classified' },
} as const;
const MODEL_RESULT = {
  origin: 'model',
  instructionsVersion: 'v1',
  modelId: 'model-a',
  attemptNumber: 1,
  classifiedAt: new Date(NOW_MS),
  validatedTypes: [],
} as const;
const FACTS = {
  attached: { kind: 'validated_type', eventTypeId: MEDIA_STORM, outcome: 'attached' },
  linkedToProposal: { kind: 'new_type', eventTypeId: PROPOSAL, outcome: 'linked_to_proposal' },
} as const;

/** The instant `days` days before the purge's instant. */
const daysAgo = (days: number): Date => new Date(NOW_MS - days * DAY_MS);

/** The SHA-256 of `link`, as a trace keeps it. */
const digest = (link: string): Uint8Array =>
  new Uint8Array(createHash('sha256').update(link).digest());

const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString('hex');

/** The digests in hexadecimal, sorted: Vitest reports a difference between two lists at once. */
const sortedHex = (digests: readonly Uint8Array[]): string[] =>
  digests.map((bytes) => hex(bytes)).toSorted((left, right) => left.localeCompare(right, 'en'));

/** Saves the owner's value of a parameter over its version, in a transaction of its own. */
async function save<K extends OverridableKey>(db: Database, change: ParamChange<K>) {
  return db.transaction(async (tx) => setParam(tx, change));
}

describe('the purge of the articles', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let sourceId: number;
  let eventId: number;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    await insertEventType(db);
    await insertEventType(db, { id: PROPOSAL, name: 'Courtside feud', status: 'proposed' });
    await insertPlayer(db);
    await insertPlayer(db, { source: 'p02' });
    const event = await insertDetectedEvent(db, { playerId: PLAYER });
    eventId = event.id;
    const source = await insertPressSource(db);
    sourceId = source.id;
    await save(db, { key: 'display.timeZone', value: 'America/New_York', expectedVersion: 0 });
    return database.close;
  }, DATABASE_TEST_TIMEOUT_MS);

  async function purge() {
    return db.transaction(async (tx) => purgeExpired(tx, { now: NOW }));
  }

  /** The id of a task run of the collection written now. */
  async function newRunId(): Promise<number> {
    const run = await insertCollectionRun(db);
    return run.id;
  }

  /** An article not relevant since `days` days ago, collected `collectedDays` days ago. */
  async function notRelevant(days: number, collectedDays = days) {
    return insertArticle(db, {
      pressSourceId: sourceId,
      overrides: {
        ...NOT_RELEVANT,
        retentionClockStartedAt: daysAgo(days),
        firstCollectedAt: daysAgo(collectedDays),
        retainedPublishedAt: daysAgo(collectedDays + 1),
      },
    });
  }

  /** Writes `wanted` articles not relevant for 30 days, too many for one `insertArticle` each. */
  async function manyNotRelevant(wanted: number) {
    const rows = Array.from({ length: wanted }, (_, index) => ({
      ...NOT_RELEVANT,
      title: 'Late report',
      titleKey: 'late report',
      outletName: 'Harbor City Hoops Daily',
      link: `https://news.example.test/stories/many-${String(index)}`,
      retainedPublishedAt: daysAgo(31),
      retainedPublishedAtPrecision: 'exact' as const,
      firstCollectedAt: daysAgo(30),
      retentionClockStartedAt: daysAgo(30),
      language: 'en' as const,
      firstPressSourceId: sourceId,
    }));
    for (let start = 0; start < wanted; start += ARTICLES_PER_INSERT) {
      await db.insert(articles).values(rows.slice(start, start + ARTICLES_PER_INSERT));
    }
  }

  /** An article in `status`, with an excerpt, collected `days` days ago. */
  async function collected(
    status: 'to_analyze' | 'awaiting_classification' | 'attached' | 'linked_to_proposal',
    days: number,
    overrides: Partial<typeof articles.$inferInsert> = {},
  ) {
    return insertArticle(db, {
      pressSourceId: sourceId,
      overrides: {
        processingStatus: status,
        excerpt: EXCERPT,
        firstCollectedAt: daysAgo(days),
        retainedPublishedAt: daysAgo(days + 1),
        ...overrides,
      },
    });
  }

  /** Writes a part of the article for `playerId` in `state`. */
  async function insertPart(articleId: number, playerId: string, state: keyof typeof PART_STATES) {
    const [part] = await db
      .insert(articleParts)
      .values({
        articleId,
        playerId,
        recognizedBy: 'prefilter',
        recognizedAt: new Date(NOW_MS),
        ...PART_STATES[state],
      })
      .returning();
    return part?.id ?? 0;
  }

  /** Gives the article a classified part of `playerId` with one fact of `outcome`. */
  async function addFact(articleId: number, outcome: keyof typeof FACTS, playerId = PLAYER) {
    const articlePartId = await insertPart(articleId, playerId, 'classified');
    const [result] = await db
      .insert(classificationResults)
      .values({ articlePartId, ...MODEL_RESULT })
      .returning();
    const [fact] = await db
      .insert(classificationFacts)
      .values({ classificationResultId: result?.id ?? 0, ...FACTS[outcome] })
      .returning();
    return fact?.id ?? 0;
  }

  /** Attaches the article to the detected event through a fact of its own. */
  async function attach(articleId: number) {
    const classificationFactId = await addFact(articleId, 'attached');
    await db.insert(articleAttachments).values({
      articleId,
      playerEventId: eventId,
      classificationFactId,
      attachedAt: new Date(NOW_MS),
    });
  }

  /** The stored article `id`: its excerpt and version, an empty list once it is gone. */
  async function stored(id: number) {
    return db
      .select({ id: articles.id, excerpt: articles.excerpt, version: articles.rowVersion })
      .from(articles)
      .where(eq(articles.id, id));
  }

  /** The excerpt of the stored article `id`, undefined when the article is gone. */
  async function excerptOf(id: number): Promise<string | null | undefined> {
    const [row] = await stored(id);
    return row?.excerpt;
  }

  async function traces() {
    return db
      .select({
        digest: dedupTraces.linkSha256,
        firstCollectedAt: dedupTraces.firstCollectedAt,
        deletedAt: dedupTraces.articleDeletedAt,
      })
      .from(dedupTraces)
      .orderBy(asc(dedupTraces.id));
  }

  /** A trace of `link` whose article was deleted `deletedDaysAgo` days ago. */
  async function insertTrace(link: string, deletedDaysAgo: number) {
    await db.insert(dedupTraces).values({
      linkSha256: digest(link),
      firstCollectedAt: daysAgo(deletedDaysAgo + 20),
      articleDeletedAt: daysAgo(deletedDaysAgo),
    });
  }

  describe('the not-relevant articles', () => {
    it('[COL-36] [COL-34] [CA-COL-15] deletes a not-relevant article of 30 days, leaves a trace of its cleaned link and first collection, and stores it no more when its feed offers it again', async () => {
      const article = await notRelevant(30);
      await addFact(article.id, 'attached', OTHER_PLAYER);

      const figures = await purge();

      expect(figures).toStrictEqual({ ...NOTHING, articleCount: 1 });
      expect(await stored(article.id)).toStrictEqual([]);
      expect(await db.select().from(articleParts)).toStrictEqual([]);
      expect(await traces()).toStrictEqual([
        {
          digest: digest(article.link),
          firstCollectedAt: article.firstCollectedAt,
          deletedAt: new Date(NOW_MS),
        },
      ]);
      const read: ItemRead = {
        source: { id: sourceId, outletName: 'Harbor City Hoops Daily' },
        taskRunId: await newRunId(),
        collectedAt: toEpochMs(NOW_MS + DAY_MS),
        params: await getParams(db),
      };
      const item: CollectedItem = {
        identifier: null,
        link: article.link,
        title: article.title,
        originOutlet: null,
        excerpt: null,
        language: 'en',
        retained: { at: toEpochMs(NOW_MS - DAY_MS), precision: 'exact' },
      };
      const again = await db.transaction(async (tx) => recordItem(tx, item, read));
      expect(again).toStrictEqual({ kind: 'traced' });
    });

    it('[COL-36] [CL-COL-08] counts the term from the clock: 30 days deletes, 29 days and a recent clock on an old article keep', async () => {
      const due = await notRelevant(30);
      const nearly = await notRelevant(29);
      const waited = await notRelevant(10, 40);

      const figures = await purge();

      expect(figures.articleCount).toBe(1);
      expect(await stored(due.id)).toStrictEqual([]);
      expect(await stored(nearly.id)).toHaveLength(1);
      expect(await stored(waited.id)).toHaveLength(1);
    });

    it('[COL-36] [COL-37] [CL-COL-08] reads the term of the articles and of the excerpts from collection.notRelevantRetentionDays', async () => {
      await save(db, { key: 'collection.notRelevantRetentionDays', value: 10, expectedVersion: 0 });
      const due = await notRelevant(10);
      const nearly = await notRelevant(9);
      const dueExcerpt = await collected('attached', 10);
      const nearlyExcerpt = await collected('attached', 9);

      const figures = await purge();

      expect([figures.articleCount, figures.excerptCount]).toStrictEqual([1, 1]);
      expect(await stored(due.id)).toStrictEqual([]);
      expect(await stored(nearly.id)).toHaveLength(1);
      expect(await excerptOf(dueExcerpt.id)).toBeNull();
      expect(await excerptOf(nearlyExcerpt.id)).toBe(EXCERPT);
    });

    it('[COL-38] never deletes an article to analyze, awaiting classification, linked to a proposal or attached, whatever its age', async () => {
      const toAnalyze = await collected('to_analyze', 400);
      const waiting = await collected('awaiting_classification', 400);
      const linked = await collected('linked_to_proposal', 400);
      await addFact(linked.id, 'linkedToProposal');
      const attached = await collected('attached', 400);
      await attach(attached.id);

      const figures = await purge();

      expect(figures.articleCount).toBe(0);
      const left = await Promise.all(
        [toAnalyze, waiting, linked, attached].map(async ({ id }) => stored(id)),
      );
      expect(left.map((rows) => rows.length)).toStrictEqual([1, 1, 1, 1]);
      expect(await traces()).toStrictEqual([]);
    });

    it('[COL-36] [COL-34] purges, in one pass, more articles than one insert of their traces can hold, leaving a trace each', async () => {
      await manyNotRelevant(MORE_THAN_ONE_INSERT_HOLDS);

      const figures = await purge();

      expect(figures).toStrictEqual({ ...NOTHING, articleCount: MORE_THAN_ONE_INSERT_HOLDS });
      expect(await db.select({ articles: count() }).from(articles)).toStrictEqual([
        { articles: 0 },
      ]);
      const written = await traces();
      const expected = Array.from({ length: MORE_THAN_ONE_INSERT_HOLDS }, (_, index) =>
        digest(`https://news.example.test/stories/many-${String(index)}`),
      );
      expect(written).toHaveLength(MORE_THAN_ONE_INSERT_HOLDS);
      expect(sortedHex(written.map((trace) => trace.digest))).toStrictEqual(sortedHex(expected));
    });

    it('[COL-38] selects by the status too: a clock on an article to analyze, which the database refuses, does not delete it', async () => {
      const article = await collected('to_analyze', 40);

      const outcome = db.transaction(async (tx) => {
        // Dropped in this transaction alone, which is rolled back: no such row can exist.
        await tx.execute(sql`alter table articles drop constraint articles_retention_clock_check`);
        await tx
          .update(articles)
          .set({ retentionClockStartedAt: daysAgo(40) })
          .where(eq(articles.id, article.id));
        const figures = await purgeExpired(tx, { now: NOW });
        expect(figures).toStrictEqual(NOTHING);
        tx.rollback();
      });

      await expect(outcome).rejects.toThrow(TransactionRollbackError);
    });

    it('[COL-34] replaces the trace that an article of the same link already has', async () => {
      const article = await notRelevant(30);
      await db.insert(dedupTraces).values({
        linkSha256: digest(article.link),
        firstCollectedAt: daysAgo(100),
        articleDeletedAt: daysAgo(10),
      });

      const figures = await purge();

      expect(figures).toStrictEqual({ ...NOTHING, articleCount: 1 });
      expect(await traces()).toStrictEqual([
        {
          digest: digest(article.link),
          firstCollectedAt: article.firstCollectedAt,
          deletedAt: new Date(NOW_MS),
        },
      ]);
    });
  });

  describe('the excerpts', () => {
    it('[COL-37] [COL-38] [CA-COL-16] erases only the excerpt of an attached article collected 40 days ago and keeps it and the article awaiting classification', async () => {
      const attached = await collected('attached', 40);
      await attach(attached.id);
      const waiting = await collected('awaiting_classification', 40);
      await insertPart(waiting.id, PLAYER, 'pending');

      const figures = await purge();

      expect(figures).toStrictEqual({ ...NOTHING, excerptCount: 1 });
      expect(await stored(attached.id)).toStrictEqual([
        { id: attached.id, excerpt: null, version: attached.rowVersion + 1 },
      ]);
      expect(await stored(waiting.id)).toStrictEqual([
        { id: waiting.id, excerpt: EXCERPT, version: waiting.rowVersion },
      ]);
    });

    it('[COL-37] [CL-COL-08] erases the excerpt at 30 days from the first collection and not at 29, and leaves the articles to analyze and an attached article without excerpt as they are', async () => {
      const due = await collected('attached', 30);
      const nearly = await collected('attached', 29);
      const toAnalyze = await collected('to_analyze', 90);
      const bare = await collected('attached', 90, { excerpt: null });

      const figures = await purge();

      expect(figures.excerptCount).toBe(1);
      expect(await stored(due.id)).toStrictEqual([{ id: due.id, excerpt: null, version: 2 }]);
      expect(await stored(nearly.id)).toStrictEqual([
        { id: nearly.id, excerpt: EXCERPT, version: 1 },
      ]);
      expect(await stored(toAnalyze.id)).toStrictEqual([
        { id: toAnalyze.id, excerpt: EXCERPT, version: 1 },
      ]);
      expect(await stored(bare.id)).toStrictEqual([{ id: bare.id, excerpt: null, version: 1 }]);
    });

    it('[DSN-09] [CL-DSN-12] keeps the excerpt of an article that a fact links to a pending proposal', async () => {
      const attached = await collected('attached', 60);
      await attach(attached.id);
      await addFact(attached.id, 'linkedToProposal', OTHER_PLAYER);
      const linkedOnly = await collected('linked_to_proposal', 60);
      await addFact(linkedOnly.id, 'linkedToProposal');

      const figures = await purge();

      expect(figures.excerptCount).toBe(0);
      expect(await excerptOf(attached.id)).toBe(EXCERPT);
      expect(await excerptOf(linkedOnly.id)).toBe(EXCERPT);
    });

    it('[DSN-09] [CL-COL-08] erases the excerpt at the first purge after the proposal is decided', async () => {
      const article = await collected('attached', 60);
      await attach(article.id);
      const proposalFactId = await addFact(article.id, 'linkedToProposal', OTHER_PLAYER);
      await purge();
      await db
        .update(classificationFacts)
        .set({ outcome: 'superseded' })
        .where(eq(classificationFacts.id, proposalFactId));

      const figures = await purge();

      expect(figures.excerptCount).toBe(1);
      expect(await excerptOf(article.id)).toBeNull();
    });

    it('[DSN-09] [CL-DSN-12] erases the excerpt of an attached article whose other part is still pending', async () => {
      const article = await collected('attached', 60);
      await attach(article.id);
      await insertPart(article.id, OTHER_PLAYER, 'pending');

      const figures = await purge();

      expect(figures.excerptCount).toBe(1);
      expect(await excerptOf(article.id)).toBeNull();
    });
  });

  describe('the deduplication traces', () => {
    it('[COL-34] expires a trace 180 days after its article was deleted and keeps one of 179 days', async () => {
      await insertTrace('https://news.example.test/stories/old', 180);
      await insertTrace('https://news.example.test/stories/recent', 179);

      const figures = await purge();

      expect(figures).toStrictEqual({ ...NOTHING, traceCount: 1 });
      const left = await traces();
      expect(left.map((trace) => trace.digest)).toStrictEqual([
        digest('https://news.example.test/stories/recent'),
      ]);
    });

    it('[COL-34] reads the term from collection.dedupTraceRetentionDays', async () => {
      await save(db, { key: 'collection.dedupTraceRetentionDays', value: 100, expectedVersion: 0 });
      await insertTrace('https://news.example.test/stories/old', 100);
      await insertTrace('https://news.example.test/stories/recent', 99);

      const figures = await purge();

      expect(figures.traceCount).toBe(1);
      expect(await traces()).toHaveLength(1);
    });

    it('[COL-34] [COL-36] expires the old trace of a link before the purge writes the new one of the same link', async () => {
      const article = await notRelevant(30);
      await db.insert(dedupTraces).values({
        linkSha256: digest(article.link),
        firstCollectedAt: daysAgo(300),
        articleDeletedAt: daysAgo(200),
      });

      const figures = await purge();

      expect(figures).toStrictEqual({ ...NOTHING, articleCount: 1, traceCount: 1 });
      expect(await traces()).toStrictEqual([
        {
          digest: digest(article.link),
          firstCollectedAt: article.firstCollectedAt,
          deletedAt: new Date(NOW_MS),
        },
      ]);
    });
  });

  describe('the figures of a pass', () => {
    it('[CL-COL-12] gives the articles deleted, the excerpts erased and the traces expired, writes no journal entry and deletes nothing more in a second pass', async () => {
      await notRelevant(31);
      await notRelevant(45);
      const first = await collected('attached', 50);
      const second = await collected('attached', 80);
      const third = await collected('attached', 35);
      await Promise.all([first, second, third].map(async ({ id }) => attach(id)));
      await insertTrace('https://news.example.test/stories/expired', 300);
      const journalBefore = await db.select().from(journalEntries);

      const firstPass = await purge();
      const secondPass = await purge();

      expect(firstPass).toStrictEqual({
        articleCount: 2,
        excerptCount: 3,
        traceCount: 1,
        sourceReadCount: 0,
        dailyCountCount: 0,
      });
      expect(secondPass).toStrictEqual(NOTHING);
      expect(await db.select().from(journalEntries)).toStrictEqual(journalBefore);
      expect(await traces()).toHaveLength(2);
    });
  });
});
