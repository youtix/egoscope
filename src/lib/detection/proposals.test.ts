import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  articleParts,
  articles,
  classificationFacts,
  createTestDatabase,
  outboxFacts,
} from '@/lib/db';
import { err, ok } from '@/lib/result';
import { attachAsOccurrence } from '@/lib/taxonomy';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertArticle,
  insertArticlePart,
  insertClassificationFact,
  insertClassificationResult,
  insertEventType,
  insertPlayer,
  insertPressSource,
  leaguePlayerId,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { deriveArticleStatus } from './article-status';
import { wakeQueue } from './classification-chain';
import {
  moveProposalFacts,
  releaseRejectedProposalArticles,
  requeueProposalArticles,
} from './proposals';
import { queue } from './queue';

import type { Database } from '@/lib/db';

vi.mock(import('./article-status'), async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, deriveArticleStatus: vi.fn(actual.deriveArticleStatus) };
});
vi.mock(import('./classification-chain'), async (importOriginal) => ({
  ...(await importOriginal()),
  wakeQueue: vi.fn(),
}));

const HOUR_MS = 3_600_000;
const NOW = toEpochMs(Date.UTC(2026, 10, 15, 19));
const hoursAgo = (hours: number): Date => new Date(NOW - hours * HOUR_MS);
const PLAYER = leaguePlayerId('p01');
const OTHER_PLAYER = leaguePlayerId('p02');
const PROPOSAL = 'courtside-heckling';
const OTHER_PROPOSAL = 'bench-benching';
const REJECTED = 'locker-room-feud';
const WITHDRAWN = 'coach-criticism';
// A part that left the queue with an answer.
const CLASSIFIED = { status: 'classified', queueEntryKind: null, queuedAt: null } as const;
// A part queued now for its automatic reclassification, in a new cycle (DET-36, CL-DET-03).
const REQUEUED = {
  status: 'pending',
  kind: 'automatic_reclassification',
  queuedAt: new Date(NOW),
  attempts: 0,
  reason: null,
} as const;
// A fact that stays linked to its proposal, and the article that it keeps linked.
const STILL_LINKED = { outcome: 'linked_to_proposal', reason: null, supersededInto: null } as const;
const LINKED_ARTICLE = { status: 'linked_to_proposal', clock: null } as const;

/** The ids of the pending parts, in the order they were written. */
async function pendingParts(reader: Parameters<typeof wakeQueue>[0]): Promise<readonly number[]> {
  const parts = await reader
    .select({ id: articleParts.id })
    .from(articleParts)
    .where(eq(articleParts.status, 'pending'))
    .orderBy(asc(articleParts.id));
  return parts.map((part) => part.id);
}

describe('the decisions on a detection proposal', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let pressSourceId: number;
  // The pending parts that each wake of the queue saw, in the caller's transaction.
  let wakes: (readonly number[])[];

  /**
   * Writes an article in the state that the fact linked to a proposal, which the test then
   * gives it, derives (CL-DET-01), unless told otherwise; gives its id.
   */
  async function article(overrides: Partial<typeof articles.$inferInsert> = {}): Promise<number> {
    const row = await insertArticle(db, {
      pressSourceId,
      overrides: {
        retainedPublishedAt: hoursAgo(10),
        processingStatus: 'linked_to_proposal',
        ...overrides,
      },
    });
    return row.id;
  }

  /** Writes a part of the article, classified unless told otherwise, and a result for it; gives both ids. */
  async function answered(
    articleId: number,
    overrides: Partial<typeof articleParts.$inferInsert> = CLASSIFIED,
    playerId = PLAYER,
  ): Promise<Readonly<{ partId: number; resultId: number }>> {
    const part = await insertArticlePart(db, { articleId, playerId, overrides });
    const result = await insertClassificationResult(db, { articlePartId: part.id });
    return { partId: part.id, resultId: result.id };
  }

  /** Writes a known-entry fact of the result linked to the proposal `typeId`; gives its id. */
  async function linked(classificationResultId: number, typeId: string): Promise<number> {
    const fact = await insertClassificationFact(db, {
      classificationResultId,
      overrides: {
        kind: 'known_entry',
        eventTypeId: typeId,
        detectionConfidence: null,
        description: null,
        novelty: null,
        outcome: 'linked_to_proposal',
        notRelevantReason: null,
      },
    });
    return fact.id;
  }

  /** Writes an article with one classified part whose fact is linked to `typeId`; gives the ids of the article and the fact. */
  async function linkedArticle(typeId: string) {
    const articleId = await article();
    const { resultId } = await answered(articleId);
    return { articleId, factId: await linked(resultId, typeId) };
  }

  async function stateOf(articleId: number) {
    const [state] = await db
      .select({
        status: articles.processingStatus,
        reasons: articles.notRelevantReasons,
        clock: articles.retentionClockStartedAt,
        rowVersion: articles.rowVersion,
      })
      .from(articles)
      .where(eq(articles.id, articleId));
    return state;
  }

  async function factOf(factId: number) {
    const [fact] = await db
      .select({
        eventTypeId: classificationFacts.eventTypeId,
        outcome: classificationFacts.outcome,
        reason: classificationFacts.notRelevantReason,
        supersededInto: classificationFacts.supersededIntoEventId,
      })
      .from(classificationFacts)
      .where(eq(classificationFacts.id, factId));
    return fact;
  }

  async function partOf(partId: number) {
    const [part] = await db
      .select({
        status: articleParts.status,
        kind: articleParts.queueEntryKind,
        queuedAt: articleParts.queuedAt,
        attempts: articleParts.cycleAttempts,
        reason: articleParts.notRelevantReason,
      })
      .from(articleParts)
      .where(eq(articleParts.id, partId));
    return part;
  }

  const requeue = async () => db.transaction(async (tx) => requeueProposalArticles(tx, PROPOSAL));
  const release = async () =>
    db.transaction(async (tx) => releaseRejectedProposalArticles(tx, PROPOSAL));
  /** Attaches the proposal to the entry as an occurrence, then moves its facts, as the type page's composed action does. */
  const attachAndMove = async (entryId: string) =>
    db.transaction(async (tx) => {
      const attached = await attachAsOccurrence(tx, PROPOSAL, { entryId, expectedVersion: 1 });
      return attached.ok ? moveProposalFacts(tx, PROPOSAL, entryId) : attached;
    });

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(NOW)));
    wakes = [];
    vi.mocked(wakeQueue).mockImplementation(async (reader) => {
      wakes.push(await pendingParts(reader));
    });
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
    await insertEventType(db);
    await insertEventType(db, {
      id: PROPOSAL,
      name: 'Courtside heckling',
      status: 'proposed',
      origin: 'detection',
    });
    await insertEventType(db, {
      id: OTHER_PROPOSAL,
      name: 'Bench benching',
      status: 'proposed',
      origin: 'detection',
    });
    await insertEventType(db, {
      id: REJECTED,
      name: 'Locker-room feud',
      status: 'rejected',
      origin: 'exploration',
      rejectionReason: 'not_clean',
    });
    await insertEventType(db, {
      id: WITHDRAWN,
      name: 'Coach criticism',
      status: 'withdrawn',
      withdrawalReasonKind: 'entered',
      withdrawalReason: 'It overlapped the media storm.',
    });
    await insertPlayer(db);
    await insertPlayer(db, { source: 'p02' });
    ({ id: pressSourceId } = await insertPressSource(db));
  }, DATABASE_TEST_TIMEOUT_MS);

  describe('requeueProposalArticles', () => {
    it('[DET-36] [DET-12] [CL-DET-03] supersedes each linked fact and queues its classified part as an automatic reclassification of a new cycle, triggered now, pulling the wake plan', async () => {
      const spent = await article();
      const spentPart = await answered(spent, { ...CLASSIFIED, cycleAttempts: 2 });
      const spentFact = await linked(spentPart.resultId, PROPOSAL);
      // A part whose later answer had no fact while its earlier link stayed (CL-DET-03).
      const emptied = await article();
      const emptiedPart = await answered(emptied, { ...CLASSIFIED, notRelevantReason: 'no_fact' });
      const emptiedFact = await linked(emptiedPart.resultId, PROPOSAL);
      const other = await linkedArticle(OTHER_PROPOSAL);

      await expect(requeue()).resolves.toStrictEqual(ok(2));

      const superseded = { eventTypeId: PROPOSAL, outcome: 'superseded', reason: null };
      await expect(
        Promise.all([factOf(spentFact), factOf(emptiedFact), factOf(other.factId)]),
      ).resolves.toStrictEqual([
        { ...superseded, supersededInto: null },
        { ...superseded, supersededInto: null },
        { ...STILL_LINKED, eventTypeId: OTHER_PROPOSAL },
      ]);
      await expect(
        Promise.all([partOf(spentPart.partId), partOf(emptiedPart.partId)]),
      ).resolves.toStrictEqual([REQUEUED, REQUEUED]);
      await expect(
        Promise.all([stateOf(spent), stateOf(emptied), stateOf(other.articleId)]),
      ).resolves.toMatchObject([
        { status: 'awaiting_classification', clock: null, rowVersion: 2 },
        { status: 'awaiting_classification', clock: null, rowVersion: 2 },
        { ...LINKED_ARTICLE, rowVersion: 1 },
      ]);
      expect(wakes).toStrictEqual([[spentPart.partId, emptiedPart.partId]]);
    });

    it('[DET-36] [CL-DET-13] [CL-DET-03] keeps a part already pending where it is, and places the requeued parts after the automatic items that entered before them', async () => {
      const requested = await article();
      const requestedPart = await answered(requested, {
        queueEntryKind: 'owner_request',
        queuedAt: hoursAgo(1),
        cycleAttempts: 1,
      });
      await linked(requestedPart.resultId, PROPOSAL);
      const awaiting = { processingStatus: 'awaiting_classification' } as const;
      const earlier = await article({ ...awaiting, retainedPublishedAt: hoursAgo(30) });
      await insertArticlePart(db, {
        articleId: earlier,
        playerId: OTHER_PLAYER,
        overrides: { queueEntryKind: 'automatic_reclassification', queuedAt: hoursAgo(2) },
      });
      const first = await article({ ...awaiting, retainedPublishedAt: hoursAgo(40) });
      await insertArticlePart(db, {
        articleId: first,
        playerId: PLAYER,
        overrides: { queuedAt: hoursAgo(5) },
      });
      const { articleId: validated } = await linkedArticle(PROPOSAL);
      await db
        .update(articles)
        .set({ retainedPublishedAt: hoursAgo(50) })
        .where(eq(articles.id, validated));

      await expect(requeue()).resolves.toStrictEqual(ok(2));

      await expect(partOf(requestedPart.partId)).resolves.toStrictEqual({
        status: 'pending',
        kind: 'owner_request',
        queuedAt: hoursAgo(1),
        attempts: 1,
        reason: null,
      });
      const { eligible } = await queue(db);
      expect(eligible.map((item) => [item.articleId, item.entryKind])).toStrictEqual([
        [requested, 'owner_request'],
        [earlier, 'automatic_reclassification'],
        [validated, 'automatic_reclassification'],
        [first, 'first_classification'],
      ]);
    });

    it('[DET-36] changes nothing and does not wake the queue when no fact is linked to the type', async () => {
      const other = await linkedArticle(OTHER_PROPOSAL);

      await expect(requeue()).resolves.toStrictEqual(ok(0));

      expect(wakes).toStrictEqual([]);
      await expect(stateOf(other.articleId)).resolves.toMatchObject({
        ...LINKED_ARTICLE,
        rowVersion: 1,
      });
    });

    it('[COL-35] gives back the refusal of an article state and then does not wake the queue', async () => {
      await linkedArticle(PROPOSAL);
      vi.mocked(deriveArticleStatus).mockResolvedValueOnce(err('reason_missing'));

      await expect(requeue()).resolves.toStrictEqual(err('reason_missing'));
      expect(wakes).toStrictEqual([]);
    });
  });

  describe('releaseRejectedProposalArticles', () => {
    it('[DET-36] [CL-COL-08] makes each linked fact not relevant « proposal rejected » and starts the clock of an article left with nothing else, once per article', async () => {
      const released = await article();
      const firstPart = await answered(released);
      const firstFact = await linked(firstPart.resultId, PROPOSAL);
      const otherPart = await answered(released, CLASSIFIED, OTHER_PLAYER);
      const secondFact = await linked(otherPart.resultId, PROPOSAL);
      const kept = await linkedArticle(PROPOSAL);
      const keptPart = await answered(kept.articleId, CLASSIFIED, OTHER_PLAYER);
      await linked(keptPart.resultId, OTHER_PROPOSAL);

      await expect(release()).resolves.toStrictEqual(ok(3));

      const rejected = {
        eventTypeId: PROPOSAL,
        outcome: 'not_relevant',
        reason: 'proposal_rejected',
      };
      await expect(Promise.all([factOf(firstFact), factOf(secondFact)])).resolves.toStrictEqual([
        { ...rejected, supersededInto: null },
        { ...rejected, supersededInto: null },
      ]);
      await expect(
        Promise.all([stateOf(released), stateOf(kept.articleId)]),
      ).resolves.toMatchObject([
        {
          status: 'not_relevant',
          reasons: ['proposal_rejected'],
          clock: new Date(NOW),
          rowVersion: 2,
        },
        LINKED_ARTICLE,
      ]);
      await expect(release()).resolves.toStrictEqual(ok(0));
    });

    it('[COL-35] gives back the refusal of an article state', async () => {
      await linkedArticle(PROPOSAL);
      vi.mocked(deriveArticleStatus).mockResolvedValueOnce(err('article_not_found'));

      await expect(release()).resolves.toStrictEqual(err('article_not_found'));
    });
  });

  describe('moveProposalFacts', () => {
    it('[TAX-18] [CA-TEL-18] [DET-34] moves the facts of the absorbed proposal to a pending proposal, still linked, emitting no fact', async () => {
      const { articleId, factId } = await linkedArticle(PROPOSAL);

      await expect(attachAndMove(OTHER_PROPOSAL)).resolves.toStrictEqual(ok(1));

      await expect(factOf(factId)).resolves.toStrictEqual({
        ...STILL_LINKED,
        eventTypeId: OTHER_PROPOSAL,
      });
      await expect(stateOf(articleId)).resolves.toMatchObject({ ...LINKED_ARTICLE, rowVersion: 2 });
      await expect(db.$count(outboxFacts)).resolves.toBe(0);
    });

    it.each([REJECTED, WITHDRAWN])(
      '[TAX-18] [CA-TEL-18] [DET-34] moves the facts of the absorbed proposal to %s, not relevant « type rejected or withdrawn », emitting no fact',
      async (entryId) => {
        const { articleId, factId } = await linkedArticle(PROPOSAL);
        const other = await linkedArticle(OTHER_PROPOSAL);

        await expect(attachAndMove(entryId)).resolves.toStrictEqual(ok(1));

        await expect(Promise.all([factOf(factId), factOf(other.factId)])).resolves.toStrictEqual([
          {
            eventTypeId: entryId,
            outcome: 'not_relevant',
            reason: 'type_rejected_or_withdrawn',
            supersededInto: null,
          },
          { ...STILL_LINKED, eventTypeId: OTHER_PROPOSAL },
        ]);
        await expect(stateOf(articleId)).resolves.toStrictEqual({
          status: 'not_relevant',
          reasons: ['type_rejected_or_withdrawn'],
          clock: new Date(NOW),
          rowVersion: 2,
        });
        await expect(db.$count(outboxFacts)).resolves.toBe(0);
      },
    );

    it('[COL-35] gives back the refusal of an article state', async () => {
      await linkedArticle(PROPOSAL);
      vi.mocked(deriveArticleStatus).mockResolvedValueOnce(err('article_not_found'));

      await expect(attachAndMove(OTHER_PROPOSAL)).resolves.toStrictEqual(err('article_not_found'));
    });
  });
});
