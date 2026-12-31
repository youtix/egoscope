import { createHash } from 'node:crypto';

import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  articleAttachments,
  articleParts,
  articles,
  articleSightings,
  classificationFacts,
  classificationResults,
  collectionGaps,
  collectionSourceReads,
  createTestDatabase,
  dedupTraces,
  journalEntries,
  pressSourceDailyCounts,
  pressSources,
} from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertArticle,
  insertCollectionRun,
  insertDailyCount,
  insertDetectedEvent,
  insertEventType,
  insertGap,
  insertPlayer,
  insertPressSource,
  insertSighting,
  insertSourceRead,
  leaguePlayerId,
  MEDIA_STORM,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs, toIsoDate } from '@/lib/time';

import { eraseArticlesWithoutRole, eraseDetachedArticles } from './erase';

import type { Database } from '@/lib/db';

// 2 December 2026, 15:00 UTC.
const NOW_MS = Date.UTC(2026, 11, 2, 15);
const NOW = new Date(NOW_MS);
// Two invented players of the league, followed.
const PLAYER = leaguePlayerId('p01');
const OTHER_PLAYER = leaguePlayerId('p02');
// A pending type proposal.
const PROPOSAL = 'courtside-feud';
// The parts, results and facts that the tests write here, until detection's factory holds them.
const PART_STATES = {
  pending: { status: 'pending', queueEntryKind: 'first_classification', queuedAt: NOW },
  classified: { status: 'classified' },
} as const;
const MODEL_RESULT = {
  origin: 'model',
  instructionsVersion: 'v1',
  modelId: 'model-a',
  attemptNumber: 1,
  classifiedAt: NOW,
  validatedTypes: [],
} as const;
const FACTS = {
  attached: { kind: 'validated_type', eventTypeId: MEDIA_STORM, outcome: 'attached' },
  linkedToProposal: { kind: 'new_type', eventTypeId: PROPOSAL, outcome: 'linked_to_proposal' },
  notRelevant: {
    kind: 'validated_type',
    eventTypeId: MEDIA_STORM,
    outcome: 'not_relevant',
    notRelevantReason: 'below_threshold',
  },
} as const;
const TRACE = { firstCollectedAt: NOW, articleDeletedAt: NOW };
const GONE = { article: [], sightings: [], parts: [], results: [], facts: [] };

/** The digest that a deduplication trace keeps of `link`. */
const digest = (link: string) => new Uint8Array(createHash('sha256').update(link).digest());

/** The digest of `link` in hexadecimal. */
const hexDigest = (link: string) => Buffer.from(digest(link)).toString('hex');

describe('the erasers of the collection', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let sourceId: number;
  let otherEventId: number;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    const restoreClock = installFakeClock(fixedClock(toEpochMs(NOW_MS)));
    await insertEventType(db);
    await insertEventType(db, { id: PROPOSAL, name: 'Courtside feud', status: 'proposed' });
    await insertPlayer(db);
    await insertPlayer(db, { source: 'p02' });
    const otherEvent = await insertDetectedEvent(db, { playerId: OTHER_PLAYER });
    otherEventId = otherEvent.id;
    const source = await insertPressSource(db);
    sourceId = source.id;
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  /** Writes the part of `playerId` in the article, in `state`. */
  async function insertPart(articleId: number, playerId: string, state: keyof typeof PART_STATES) {
    const [part] = await db
      .insert(articleParts)
      .values({
        articleId,
        playerId,
        recognizedBy: 'prefilter',
        recognizedAt: NOW,
        ...PART_STATES[state],
      })
      .returning();
    return part?.id ?? 0;
  }

  /** Writes an article whose part of `playerId` holds one result with one fact of `outcome`. */
  async function classifiedArticle(outcome: keyof typeof FACTS, playerId: string, title?: string) {
    const article = await insertArticle(db, {
      pressSourceId: sourceId,
      overrides: title === undefined ? {} : { title },
    });
    const articlePartId = await insertPart(article.id, playerId, 'classified');
    const [result] = await db
      .insert(classificationResults)
      .values({ articlePartId, ...MODEL_RESULT })
      .returning();
    const [fact] = await db
      .insert(classificationFacts)
      .values({ classificationResultId: result?.id ?? 0, ...FACTS[outcome] })
      .returning();
    return { article, factId: fact?.id ?? 0 };
  }

  /** An article of the first player with no role left: one not relevant fact. */
  async function withoutRole(title?: string) {
    const { article } = await classifiedArticle('notRelevant', PLAYER, title);
    return article;
  }

  /** An article of the other player that sources his event. */
  async function attachedArticle() {
    const { article, factId } = await classifiedArticle('attached', OTHER_PLAYER);
    await db.insert(articleAttachments).values({
      articleId: article.id,
      playerEventId: otherEventId,
      classificationFactId: factId,
      attachedAt: NOW,
    });
    return article;
  }

  /** An article with a fact linked to the pending proposal. */
  async function linkedToProposal() {
    const { article } = await classifiedArticle('linkedToProposal', PLAYER);
    return article;
  }

  /** An article with no role but the other player's part, which waits for its classification. */
  async function pendingForOtherPlayer() {
    const article = await withoutRole();
    await insertPart(article.id, OTHER_PLAYER, 'pending');
    return article;
  }

  /** The article `articleId` and every row that it holds, in a stable order. */
  async function footprint(articleId: number) {
    const ofArticle = eq(articleParts.articleId, articleId);
    const ofPart = eq(articleParts.id, classificationResults.articlePartId);
    const ofResult = eq(classificationResults.id, classificationFacts.classificationResultId);
    return {
      article: await db.select().from(articles).where(eq(articles.id, articleId)),
      sightings: await db
        .select()
        .from(articleSightings)
        .where(eq(articleSightings.articleId, articleId)),
      parts: await db.select().from(articleParts).where(ofArticle).orderBy(asc(articleParts.id)),
      results: await db
        .select({ result: classificationResults })
        .from(classificationResults)
        .innerJoin(articleParts, ofPart)
        .where(ofArticle)
        .orderBy(asc(classificationResults.id)),
      facts: await db
        .select({ fact: classificationFacts })
        .from(classificationFacts)
        .innerJoin(classificationResults, ofResult)
        .innerJoin(articleParts, ofPart)
        .where(ofArticle)
        .orderBy(asc(classificationFacts.id)),
    };
  }

  /** Runs `eraser` on `articleIds` in a transaction of its own, as an erasure does; sorted. */
  async function run(eraser: typeof eraseDetachedArticles, articleIds: readonly number[]) {
    const erased = await db.transaction(async (tx) => eraser(tx, articleIds));
    return erased.toSorted((left, right) => left - right);
  }

  /** Every row of the tables that may hold an article, bytes written in hexadecimal. */
  async function articleTables(): Promise<string> {
    const tables = [
      await db.select().from(articles),
      await db.select().from(articleSightings),
      await db.select().from(articleParts),
      await db.select().from(classificationResults),
      await db.select().from(classificationFacts),
      await db.select().from(dedupTraces),
    ];
    return JSON.stringify(tables, (_key, value: unknown) =>
      value instanceof Uint8Array ? Buffer.from(value).toString('hex') : value,
    );
  }

  /** The sources, daily counts, run counters and gaps. */
  async function collectionFigures() {
    return {
      sources: await db.select().from(pressSources).orderBy(asc(pressSources.id)),
      counts: await db.select().from(pressSourceDailyCounts),
      reads: await db.select().from(collectionSourceReads),
      gaps: await db.select().from(collectionGaps),
    };
  }

  /** A run that read the source, its daily count, a gap, and a trace of `link`. */
  async function insertFiguresAndTrace(link: string) {
    const collectionRun = await insertCollectionRun(db);
    await insertSourceRead(db, {
      taskRunId: collectionRun.id,
      pressSourceId: sourceId,
      overrides: { newArticles: 1, itemsRead: 3 },
    });
    await insertDailyCount(db, {
      pressSourceId: sourceId,
      collectedOn: toIsoDate('2026-12-02'),
      overrides: { newArticles: 1, prefilterKept: 1 },
    });
    await insertGap(db, { pressSourceId: sourceId });
    await db.insert(dedupTraces).values({ ...TRACE, linkSha256: digest(link) });
  }

  describe('eraseDetachedArticles', () => {
    it('[COL-37] [DSN-34] deletes a detached article attached to no other event with its sightings, parts, results and facts, and keeps one still attached to another event', async () => {
      const lone = await withoutRole();
      const shared = await attachedArticle();
      const sharedBefore = await footprint(shared.id);
      const loneBefore = await footprint(lone.id);
      expect([loneBefore.sightings, loneBefore.facts].map((rows) => rows.length)).toStrictEqual([
        1, 1,
      ]);

      expect(await run(eraseDetachedArticles, [lone.id, shared.id])).toStrictEqual([lone.id]);
      expect(await footprint(lone.id)).toStrictEqual(GONE);
      expect(await footprint(shared.id)).toStrictEqual(sharedBefore);
    });

    it("[COL-37] [DSN-34] deletes at once an article whose fact is linked to a pending proposal and one that holds another player's pending part", async () => {
      const linked = await linkedToProposal();
      const pending = await pendingForOtherPlayer();

      const erased = await run(eraseDetachedArticles, [linked.id, pending.id]);

      expect(erased).toStrictEqual([linked.id, pending.id]);
      expect(await footprint(linked.id)).toStrictEqual(GONE);
      expect(await footprint(pending.id)).toStrictEqual(GONE);
    });

    it('[COL-37] erases only the articles it is given, never a scan of the others', async () => {
      const detached = await withoutRole();
      const other = await withoutRole();
      const otherBefore = await footprint(other.id);

      expect(await run(eraseDetachedArticles, [detached.id])).toStrictEqual([detached.id]);
      expect(await footprint(other.id)).toStrictEqual(otherBefore);
    });

    it('[COL-37] [CL-TRV-10] removes the deleted article from the journal entries that name it, and only from them', async () => {
      const lone = await withoutRole();
      const shared = await attachedArticle();
      const entry = {
        category: 'user_action',
        level: 'info',
        messageKey: 'article.status',
      } as const;
      await db.insert(journalEntries).values([
        { ...entry, lot2ObjectKind: 'article', lot2ObjectId: lone.id },
        { ...entry, lot2ObjectKind: 'article', lot2ObjectId: shared.id },
      ]);

      await run(eraseDetachedArticles, [lone.id, shared.id]);

      const named = await db
        .select({ kind: journalEntries.lot2ObjectKind, id: journalEntries.lot2ObjectId })
        .from(journalEntries)
        .orderBy(asc(journalEntries.id));
      expect(named).toStrictEqual([
        { kind: null, id: null },
        { kind: 'article', id: shared.id },
      ]);
    });

    it('[COL-37] [DSN-34] writes no deduplication trace and removes one that holds the deleted article link', async () => {
      const lone = await withoutRole();
      const shared = await attachedArticle();
      await db.insert(dedupTraces).values([
        { ...TRACE, linkSha256: digest(lone.link) },
        { ...TRACE, linkSha256: digest(shared.link) },
      ]);

      await run(eraseDetachedArticles, [lone.id, shared.id]);

      const traces = await db.select({ link: dedupTraces.linkSha256 }).from(dedupTraces);
      expect(traces).toStrictEqual([{ link: digest(shared.link) }]);
    });

    it('[COL-37] deletes in the caller transaction, so that its rollback keeps the article', async () => {
      const lone = await withoutRole();
      const before = await footprint(lone.id);

      await expect(
        db.transaction(async (tx) => {
          await eraseDetachedArticles(tx, [lone.id]);
          tx.rollback();
        }),
      ).rejects.toThrow('Rollback');
      expect(await footprint(lone.id)).toStrictEqual(before);
    });
  });

  describe('eraseArticlesWithoutRole', () => {
    it('[CL-COL-16] deletes each given article left with no role, with its sightings, parts, results and facts, and no other article', async () => {
      const first = await withoutRole();
      const second = await withoutRole();
      const notGiven = await withoutRole();
      const notGivenBefore = await footprint(notGiven.id);

      const erased = await run(eraseArticlesWithoutRole, [first.id, second.id]);

      expect(erased).toStrictEqual([first.id, second.id]);
      expect(await footprint(first.id)).toStrictEqual(GONE);
      expect(await footprint(second.id)).toStrictEqual(GONE);
      expect(await footprint(notGiven.id)).toStrictEqual(notGivenBefore);
    });

    it.each([
      ['still attached to an event', attachedArticle],
      ['with a fact linked to a pending proposal', linkedToProposal],
      ["with another player's pending part", pendingForOtherPlayer],
    ])('[CL-COL-16] keeps an article %s with its roles', async (_role, withRole) => {
      const lone = await withoutRole();
      const kept = await withRole();
      const keptBefore = await footprint(kept.id);

      expect(await run(eraseArticlesWithoutRole, [kept.id, lone.id])).toStrictEqual([lone.id]);
      expect(await footprint(kept.id)).toStrictEqual(keptBefore);
      expect(await footprint(lone.id)).toStrictEqual(GONE);
    });
  });

  it.each([
    ['eraseDetachedArticles', eraseDetachedArticles],
    ['eraseArticlesWithoutRole', eraseArticlesWithoutRole],
  ])(
    '[COL-29] [DSN-34] [CL-TRV-10] %s erases the articles among more identifiers than one statement binds, with their traces and journal mentions',
    async (_name, eraser) => {
      const given = [
        await withoutRole(),
        await withoutRole(),
        await withoutRole(),
        await withoutRole(),
      ];
      const notGiven = await withoutRole();
      const all = [...given, notGiven];
      await db
        .insert(dedupTraces)
        .values(all.map(({ link }) => ({ ...TRACE, linkSha256: digest(link) })));
      const entry = {
        category: 'user_action',
        level: 'info',
        messageKey: 'article.status',
        lot2ObjectKind: 'article',
      } as const;
      await db.insert(journalEntries).values(all.map(({ id }) => ({ ...entry, lot2ObjectId: id })));
      // One more than a statement binds: the four articles at the first place, the 1,000th,
      // the 1,001st and the last, the others naming no article.
      const ids = Array.from({ length: 65_536 }, (_, index) => 1_000_000 + index);
      for (const [rank, place] of [0, 999, 1000, 65_535].entries()) {
        ids[place] = given[rank]?.id ?? 0;
      }

      expect(await run(eraser, ids)).toStrictEqual(given.map(({ id }) => id));
      expect(await db.select({ id: articles.id }).from(articles)).toStrictEqual([
        { id: notGiven.id },
      ]);
      expect(await db.select({ link: dedupTraces.linkSha256 }).from(dedupTraces)).toStrictEqual([
        { link: digest(notGiven.link) },
      ]);
      const named = await db
        .select({ id: journalEntries.lot2ObjectId })
        .from(journalEntries)
        .orderBy(asc(journalEntries.id));
      expect(named).toStrictEqual([null, null, null, null, notGiven.id].map((id) => ({ id })));
    },
  );

  it.each([
    ['eraseDetachedArticles', eraseDetachedArticles],
    ['eraseArticlesWithoutRole', eraseArticlesWithoutRole],
  ])(
    '[COL-29] [DSN-34] %s leaves no row holding the erased article link or title, and keeps sources, daily counts, run counters and gaps',
    async (_name, eraser) => {
      const title = 'Lakeshore center quietly enters a rehabilitation clinic';
      const erased = await withoutRole(title);
      const secondSource = await insertPressSource(db, { overrides: { outletName: 'Pier Hoops' } });
      await insertSighting(db, { articleId: erased.id, pressSourceId: secondSource.id });
      await insertFiguresAndTrace(erased.link);
      await attachedArticle();
      const figures = await collectionFigures();
      const held = [erased.link, title, hexDigest(erased.link)];
      const before = await articleTables();
      expect(held.filter((text) => before.includes(text))).toStrictEqual(held);

      await run(eraser, [erased.id]);

      const after = await articleTables();
      expect(held.filter((text) => after.includes(text))).toStrictEqual([]);
      expect(after).toContain(MEDIA_STORM);
      expect(await collectionFigures()).toStrictEqual(figures);
    },
  );
});
