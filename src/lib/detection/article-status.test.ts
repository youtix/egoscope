import { eq, TransactionRollbackError } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import { articleParts, articles, createTestDatabase } from '@/lib/db';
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

import type { classificationFacts, Database } from '@/lib/db';

const HOUR_MS = 3_600_000;
const NOW = toEpochMs(Date.UTC(2026, 10, 15, 19));
const hoursAgo = (hours: number): Date => new Date(NOW - hours * HOUR_MS);
const FIRST = leaguePlayerId('p01');
const SECOND = leaguePlayerId('p02');
const THIRD = leaguePlayerId('p04');
// A part that left the queue, classified with or without a reason, or closed.
const CLASSIFIED = { status: 'classified', queueEntryKind: null, queuedAt: null } as const;
const CLOSED = {
  status: 'closed',
  queueEntryKind: null,
  queuedAt: null,
  notRelevantReason: 'no_followed_player',
} as const;
// The columns of a validated-type fact, which a fact of another kind leaves empty.
const NO_VALIDATED_TYPE = { detectionConfidence: null, description: null, novelty: null } as const;

describe('deriveArticleStatus', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let pressSourceId: number;

  /** Writes an article first collected ten hours ago, awaiting classification unless told otherwise. */
  async function article(overrides: Partial<typeof articles.$inferInsert> = {}): Promise<number> {
    const { id } = await insertArticle(db, {
      pressSourceId,
      overrides: {
        retainedPublishedAt: hoursAgo(10),
        firstCollectedAt: hoursAgo(10),
        processingStatus: 'awaiting_classification',
        ...overrides,
      },
    });
    return id;
  }

  /** Writes a part of the article, pending unless told otherwise; gives its id. */
  async function part(
    articleId: number,
    playerId: string,
    overrides: Partial<typeof articleParts.$inferInsert> = {},
  ): Promise<number> {
    const { id } = await insertArticlePart(db, { articleId, playerId, overrides });
    return id;
  }

  /** Writes a model's answer for the part holding one fact per override. */
  async function facts(
    articlePartId: number,
    ...overrides: readonly Partial<typeof classificationFacts.$inferInsert>[]
  ): Promise<void> {
    const { id } = await insertClassificationResult(db, { articlePartId });
    for (const each of overrides) {
      await insertClassificationFact(db, { classificationResultId: id, overrides: each });
    }
  }

  const derive = async (articleId: number) =>
    db.transaction(async (tx) => deriveArticleStatus(tx, articleId));

  async function stateOf(articleId: number) {
    const [row] = await db
      .select({
        status: articles.processingStatus,
        reasons: articles.notRelevantReasons,
        clock: articles.retentionClockStartedAt,
      })
      .from(articles)
      .where(eq(articles.id, articleId));
    return row;
  }

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(NOW)));
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
    await insertEventType(db);
    await insertPlayer(db);
    await insertPlayer(db, { source: 'p02' });
    await insertPlayer(db, { source: 'p04' });
    ({ id: pressSourceId } = await insertPressSource(db));
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[COL-35] [CL-DET-01] [CL-COL-08] makes an article in which nobody is recognized not relevant for no followed player, its clock running from its first collection', async () => {
    const nobody = await article({ processingStatus: 'to_analyze' });

    await expect(derive(nobody)).resolves.toStrictEqual({ ok: true, value: 'not_relevant' });
    await expect(stateOf(nobody)).resolves.toStrictEqual({
      status: 'not_relevant',
      reasons: ['no_followed_player'],
      clock: hoursAgo(10),
    });
  });

  it('[COL-35] [CL-COL-08] [CL-DET-23] starts the clock of an article that waited when its last part closes for a paused player, not at its first collection', async () => {
    const unfollowed = await article({ firstCollectedAt: hoursAgo(8) });
    await part(unfollowed, FIRST, CLOSED);

    await expect(derive(unfollowed)).resolves.toStrictEqual({ ok: true, value: 'not_relevant' });
    await expect(stateOf(unfollowed)).resolves.toStrictEqual({
      status: 'not_relevant',
      reasons: ['no_followed_player'],
      clock: new Date(NOW),
    });
  });

  it('[COL-35] [CL-DET-01] derives each article from its own parts and facts alone', async () => {
    const attached = await article();
    await facts(await part(attached, FIRST, CLASSIFIED), {
      outcome: 'attached',
      notRelevantReason: null,
    });
    const waiting = await article();
    await part(waiting, SECOND);
    const nobody = await article({ processingStatus: 'to_analyze' });

    await expect(derive(waiting)).resolves.toStrictEqual({
      ok: true,
      value: 'awaiting_classification',
    });
    await expect(derive(nobody)).resolves.toStrictEqual({ ok: true, value: 'not_relevant' });
    await expect(stateOf(nobody)).resolves.toStrictEqual({
      status: 'not_relevant',
      reasons: ['no_followed_player'],
      clock: hoursAgo(10),
    });
  });

  it('[COL-35] [CL-DET-01] puts a pending part ahead of a not-relevant one, and a fact linked to a proposal ahead of a pending part', async () => {
    const id = await article();
    await part(id, FIRST);
    await facts(await part(id, SECOND, CLASSIFIED), { outcome: 'not_relevant' });
    const pending = await derive(id);
    await facts(await part(id, THIRD, CLASSIFIED), {
      ...NO_VALIDATED_TYPE,
      kind: 'known_entry',
      outcome: 'linked_to_proposal',
      notRelevantReason: null,
    });
    const linked = await derive(id);

    expect([pending, linked]).toStrictEqual([
      { ok: true, value: 'awaiting_classification' },
      { ok: true, value: 'linked_to_proposal' },
    ]);
    await expect(stateOf(id)).resolves.toStrictEqual({
      status: 'linked_to_proposal',
      reasons: ['below_threshold'],
      clock: null,
    });
  });

  it('[COL-35] [CL-DET-01] makes an article attached as soon as one fact is attached, keeping the reasons of the others for a rescue', async () => {
    const id = await article();
    await part(id, FIRST);
    await facts(
      await part(id, SECOND, { ...CLASSIFIED }),
      {
        ...NO_VALIDATED_TYPE,
        kind: 'new_type',
        outcome: 'linked_to_proposal',
        notRelevantReason: null,
      },
      { outcome: 'attached', notRelevantReason: null },
      { outcome: 'not_relevant', notRelevantReason: 'old_fact' },
    );

    await expect(derive(id)).resolves.toStrictEqual({ ok: true, value: 'attached' });
    await expect(stateOf(id)).resolves.toStrictEqual({
      status: 'attached',
      reasons: ['old_fact'],
      clock: null,
    });
  });

  it('[COL-35] [CL-DET-01] [CL-COL-08] makes an article not relevant once no part is pending, with every distinct reason of its parts and facts, its clock from then', async () => {
    const id = await article();
    await part(id, FIRST, { ...CLASSIFIED, notRelevantReason: 'no_fact' });
    await facts(
      await part(id, SECOND, { ...CLASSIFIED }),
      { outcome: 'not_relevant', notRelevantReason: 'below_threshold' },
      { outcome: 'not_relevant', notRelevantReason: 'old_fact' },
      { outcome: 'not_relevant', notRelevantReason: 'below_threshold' },
      { outcome: 'superseded', notRelevantReason: null },
    );
    await part(id, THIRD, CLOSED);

    await expect(derive(id)).resolves.toStrictEqual({ ok: true, value: 'not_relevant' });
    const state = await stateOf(id);

    expect(state?.reasons).toHaveLength(4);
    expect(new Set(state?.reasons)).toStrictEqual(
      new Set(['no_fact', 'no_followed_player', 'below_threshold', 'old_fact']),
    );
    expect(state).toMatchObject({ status: 'not_relevant', clock: new Date(NOW) });
  });

  it('[COL-35] [CL-COL-08] keeps the clock while the article stays not relevant, and starts it again when it becomes not relevant anew', async () => {
    const id = await article({
      processingStatus: 'not_relevant',
      notRelevantReasons: ['no_fact'],
      retentionClockStartedAt: hoursAgo(5),
    });
    await part(id, FIRST, { ...CLASSIFIED, notRelevantReason: 'no_fact' });
    await derive(id);
    const kept = await stateOf(id);
    const second = await part(id, SECOND);
    await derive(id);
    const waiting = await stateOf(id);
    await db
      .update(articleParts)
      .set({ ...CLASSIFIED, notRelevantReason: 'no_fact' })
      .where(eq(articleParts.id, second));
    await derive(id);

    expect(kept?.clock).toStrictEqual(hoursAgo(5));
    expect(waiting).toStrictEqual({
      status: 'awaiting_classification',
      reasons: ['no_fact'],
      clock: null,
    });
    await expect(stateOf(id)).resolves.toMatchObject({
      status: 'not_relevant',
      clock: new Date(NOW),
    });
  });

  it("[COL-35] writes nothing when the caller's transaction rolls back, and refuses an article that does not exist", async () => {
    const id = await article({ processingStatus: 'to_analyze' });
    const rolledBack = db.transaction(async (tx) => {
      await deriveArticleStatus(tx, id);
      tx.rollback();
    });

    await expect(rolledBack).rejects.toThrow(TransactionRollbackError);
    await expect(stateOf(id)).resolves.toStrictEqual({
      status: 'to_analyze',
      reasons: [],
      clock: null,
    });
    await expect(derive(id + 1)).resolves.toStrictEqual({ ok: false, error: 'article_not_found' });
  });
});
