import { eq, inArray, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import { purgeExpired } from '@/lib/collection';
import {
  articleAttachments,
  articleParts,
  articles,
  classificationFacts,
  classificationResults,
  createTestDatabase,
  followedPlayers,
} from '@/lib/db';
import { setParam } from '@/lib/params';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertArticle,
  insertArticleAttachment,
  insertArticlePart,
  insertClassificationFact,
  insertClassificationResult,
  insertDetectedEvent,
  insertEventType,
  insertPlayer,
  insertPressSource,
  leaguePlayerId,
  MEDIA_STORM,
  readInStorageOrder,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { articleFate, notRelevant } from './article-fate';

import type { NotRelevantReason } from '@/lib/collection';
import type { Database } from '@/lib/db';
import type { EpochMs } from '@/lib/time';

const NOW = toEpochMs(Date.UTC(2026, 10, 8, 17, 0));
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const P01 = leaguePlayerId('p01');
const P02 = leaguePlayerId('p02');
const MODEL = 'workersAi/@cf/zai-org/glm-4.7-flash';
const FALLBACK = 'groq/openai/gpt-oss-120b';
const BELOW = 'The article reports the coverage of the record night.';
const CLASSIFIED = { status: 'classified', queueEntryKind: null, queuedAt: null } as const;
const ATTACHED = { outcome: 'attached', notRelevantReason: null, detectionConfidence: 85 } as const;

const hoursAgo = (hours: number): EpochMs => toEpochMs(NOW - hours * HOUR);
const at = (instant: number): Date => new Date(instant);
const idsOf = (lines: readonly Readonly<{ articleId: number }>[]): readonly number[] =>
  lines.map(({ articleId }) => articleId);

describe('the fate of the articles', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let pressSourceId: number;

  /** A kept article collected `hoursBefore` hours ago, its status and reasons as given. */
  const article = async (hoursBefore: number, reasons: readonly NotRelevantReason[] = []) => {
    const collected = at(hoursAgo(hoursBefore));
    const row = await insertArticle(db, {
      pressSourceId,
      overrides: {
        retainedPublishedAt: collected,
        firstCollectedAt: collected,
        processingStatus: reasons.length === 0 ? 'attached' : 'not_relevant',
        notRelevantReasons: [...reasons],
        retentionClockStartedAt: reasons.length === 0 ? null : collected,
      },
    });
    return row.id;
  };

  /** A classified part of the article for the player, with one model result. */
  const answered = async (articleId: number, playerId: string, classifiedAt = hoursAgo(1)) => {
    const part = await insertArticlePart(db, { articleId, playerId, overrides: CLASSIFIED });
    const result = await insertClassificationResult(db, {
      articlePartId: part.id,
      overrides: { modelId: MODEL, classifiedAt: at(classifiedAt) },
    });
    return { part, result };
  };

  /** The articles that the not-relevant list gives for the reason, in its order. */
  const listedFor = async (reason: NotRelevantReason) => {
    const page = await notRelevant(db, { reason });
    return idsOf(page.items);
  };

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(NOW)));
    const database = await createTestDatabase();
    onTestFinished(database.close);
    ({ db } = database);
    await insertEventType(db);
    await insertPlayer(db);
    await insertPlayer(db, { source: 'p02' });
    ({ id: pressSourceId } = await insertPressSource(db));
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[DET-54] [DET-53] lists the recognized players, every result in order with its origin, provider and model, the attached event and the reasons', async () => {
    const articleId = await article(5, ['below_threshold', 'no_fact']);
    await db
      .update(articles)
      .set({ processingStatus: 'attached', retentionClockStartedAt: null })
      .where(eq(articles.id, articleId));
    const first = await answered(articleId, P01, hoursAgo(2));
    const below = await insertClassificationFact(db, { classificationResultId: first.result.id });
    const retry = await insertClassificationResult(db, {
      articlePartId: first.part.id,
      overrides: {
        modelId: FALLBACK,
        attemptNumber: 2,
        classifiedAt: at(hoursAgo(2)),
        playerCorrectedAt: at(hoursAgo(1)),
      },
    });
    const attached = await insertClassificationFact(db, {
      classificationResultId: retry.id,
      overrides: ATTACHED,
    });
    const event = await insertDetectedEvent(db, { playerId: P01 });
    await insertArticleAttachment(db, {
      articleId,
      playerEventId: event.id,
      classificationFactId: attached.id,
    });
    const owners = await insertArticlePart(db, {
      articleId,
      playerId: P02,
      overrides: { ...CLASSIFIED, recognizedBy: 'owner', notRelevantReason: 'no_fact' },
    });
    const ownersResult = await insertClassificationResult(db, {
      articlePartId: owners.id,
      overrides: {
        origin: 'user',
        userAction: 'added_player',
        instructionsVersion: null,
        modelId: null,
        attemptNumber: null,
        classifiedAt: at(hoursAgo(4)),
      },
    });
    // Written again, the first part, its player and the first result are stored last.
    await db
      .update(articleParts)
      .set({ recognizedAt: at(NOW) })
      .where(eq(articleParts.id, first.part.id));
    await db
      .update(followedPlayers)
      .set({ displayName: 'Ansel Varga' })
      .where(eq(followedPlayers.id, P01));
    await db
      .update(classificationResults)
      .set({ classifiedAt: sql`${classificationResults.classifiedAt}` })
      .where(eq(classificationResults.id, first.result.id));

    const fate = await readInStorageOrder(db, async (tx) => articleFate(tx, articleId));

    const stored = await db.select().from(articles).where(eq(articles.id, articleId));
    const modelResult = {
      origin: 'model',
      userAction: null,
      instructionsVersion: 'classification-v1',
      playerCorrectedAt: null,
    };
    expect(fate).toStrictEqual({
      articleId,
      title: stored[0]?.title,
      outletName: stored[0]?.outletName,
      link: stored[0]?.link,
      retainedPublishedAt: hoursAgo(5),
      processingStatus: 'attached',
      notRelevantReasons: ['below_threshold', 'no_fact'],
      players: [
        {
          playerId: P01,
          displayName: 'Ansel Varga',
          recognizedBy: 'prefilter',
          notRelevantReason: null,
        },
        {
          playerId: P02,
          displayName: 'Dario Castell',
          recognizedBy: 'owner',
          notRelevantReason: 'no_fact',
        },
      ],
      results: [
        {
          resultId: ownersResult.id,
          playerId: P02,
          origin: 'user',
          userAction: 'added_player',
          classifiedAt: hoursAgo(4),
          instructionsVersion: null,
          modelId: null,
          attemptNumber: null,
          playerCorrectedAt: null,
          facts: [],
        },
        {
          resultId: first.result.id,
          playerId: P01,
          ...modelResult,
          classifiedAt: hoursAgo(2),
          modelId: MODEL,
          attemptNumber: 1,
          facts: [
            {
              kind: 'validated_type',
              eventTypeId: MEDIA_STORM,
              detectionConfidence: below.detectionConfidence,
              justification: BELOW,
              outcome: 'not_relevant',
              notRelevantReason: 'below_threshold',
              attachedEventId: null,
            },
          ],
        },
        {
          resultId: retry.id,
          playerId: P01,
          ...modelResult,
          classifiedAt: hoursAgo(2),
          modelId: FALLBACK,
          attemptNumber: 2,
          playerCorrectedAt: hoursAgo(1),
          facts: [
            {
              kind: 'validated_type',
              eventTypeId: MEDIA_STORM,
              detectionConfidence: 85,
              justification: BELOW,
              outcome: 'attached',
              notRelevantReason: null,
              attachedEventId: event.id,
            },
          ],
        },
      ],
      attachedEventIds: [event.id],
    });
  });

  it('[DET-54] lists the facts of a result and the events of the article in their writing order', async () => {
    const articleId = await article(5);
    const { result } = await answered(articleId, P01);
    const events = [];
    const facts = [];
    for (const hours of [3, 2]) {
      const event = await insertDetectedEvent(db, { playerId: P01 });
      const fact = await insertClassificationFact(db, {
        classificationResultId: result.id,
        overrides: { ...ATTACHED, detectionConfidence: 80 + hours },
      });
      await insertArticleAttachment(db, {
        articleId,
        playerEventId: event.id,
        classificationFactId: fact.id,
        overrides: { attachedAt: at(hoursAgo(hours)) },
      });
      events.push(event.id);
      facts.push(fact.id);
    }
    // Written again, the first fact and the first attachment are stored last.
    await db
      .update(classificationFacts)
      .set({ detectionConfidence: 83 })
      .where(eq(classificationFacts.id, facts[0] ?? 0));
    await db
      .update(articleAttachments)
      .set({ attachedAt: at(hoursAgo(3)) })
      .where(eq(articleAttachments.playerEventId, events[0] ?? 0));

    const fate = await readInStorageOrder(db, async (tx) => articleFate(tx, articleId));

    expect(fate?.attachedEventIds).toStrictEqual(events);
    expect(fate?.results[0]?.facts.map((fact) => fact.attachedEventId)).toStrictEqual(events);
  });

  it('[DET-54] reads no fate for a deleted article, whose results are gone with it', async () => {
    const articleId = await article(5, ['below_threshold']);
    const { result } = await answered(articleId, P01);
    await insertClassificationFact(db, { classificationResultId: result.id });

    await db.delete(articles).where(eq(articles.id, articleId));

    await expect(articleFate(db, articleId)).resolves.toBeNull();
    await expect(
      db.select().from(classificationResults).where(eq(classificationResults.id, result.id)),
    ).resolves.toStrictEqual([]);
    await expect(
      db
        .select()
        .from(classificationFacts)
        .where(inArray(classificationFacts.classificationResultId, [result.id])),
    ).resolves.toStrictEqual([]);
  });

  it('[DET-24] [CL-DET-01] lists the kept articles with a not-relevant outcome, newest collected first', async () => {
    const attachedOnly = await article(1);
    const older = await article(4, ['no_followed_player']);
    const newer = await article(2, ['below_threshold']);
    const tied = await article(4, ['no_fact']);
    // The newest collected is the earliest published.
    await db
      .update(articles)
      .set({ retainedPublishedAt: at(hoursAgo(10)) })
      .where(eq(articles.id, newer));
    // Written again, the later article of the same instant is stored last.
    await db.update(articles).set({ title: 'Rewritten' }).where(eq(articles.id, tied));

    const page = await readInStorageOrder(db, async (tx) => notRelevant(tx));

    expect(idsOf(page.items)).toStrictEqual([newer, tied, older]);
    expect(idsOf(page.items)).not.toContain(attachedOnly);
  });

  it('[DET-24] [IHM-71] gives the model not-relevant answers of each article, its type, confidence and justification', async () => {
    const articleId = await article(2, ['below_threshold']);
    const silent = await article(3, ['no_followed_player']);
    const mixed = await answered(articleId, P01);
    const below = await insertClassificationFact(db, { classificationResultId: mixed.result.id });
    await insertClassificationFact(db, {
      classificationResultId: mixed.result.id,
      overrides: ATTACHED,
    });
    const second = await answered(articleId, P02, hoursAgo(1));
    await insertClassificationFact(db, {
      classificationResultId: second.result.id,
      overrides: { detectionConfidence: 30, justification: 'The coverage stayed local.' },
    });
    // Written again, the first answer, its result, its part and its player are stored last,
    // whichever of their tables a join reads first.
    await db
      .update(classificationFacts)
      .set({ detectionConfidence: 40 })
      .where(eq(classificationFacts.id, below.id));
    await db
      .update(classificationResults)
      .set({ classifiedAt: sql`${classificationResults.classifiedAt}` })
      .where(eq(classificationResults.id, mixed.result.id));
    await db
      .update(articleParts)
      .set({ recognizedAt: sql`${articleParts.recognizedAt}` })
      .where(eq(articleParts.id, mixed.part.id));
    await db
      .update(followedPlayers)
      .set({ displayName: 'Ansel Varga' })
      .where(eq(followedPlayers.id, P01));

    const page = await readInStorageOrder(db, async (tx) => notRelevant(tx));

    const [stored] = await db.select().from(articles).where(eq(articles.id, articleId));
    expect(page.items).toStrictEqual([
      {
        articleId,
        title: stored?.title,
        outletName: stored?.outletName,
        link: stored?.link,
        retainedPublishedAt: hoursAgo(2),
        processingStatus: 'not_relevant',
        reasons: ['below_threshold'],
        deletionDueAt: hoursAgo(2) + 30 * DAY,
        answers: [
          {
            playerId: P01,
            displayName: 'Ansel Varga',
            reason: 'below_threshold',
            eventTypeId: MEDIA_STORM,
            detectionConfidence: 40,
            justification: BELOW,
            reportedEvent: null,
          },
          {
            playerId: P02,
            displayName: 'Dario Castell',
            reason: 'below_threshold',
            eventTypeId: MEDIA_STORM,
            detectionConfidence: 30,
            justification: 'The coverage stayed local.',
            reportedEvent: null,
          },
        ],
      },
      expect.objectContaining({ articleId: silent, answers: [] }),
    ]);
  });

  it('[COL-36] [CL-COL-08] gives the start of the clock plus the retention in force as the deletion instant', async () => {
    const articleId = await article(100, ['below_threshold']);
    await db
      .update(articles)
      .set({ retentionClockStartedAt: at(hoursAgo(7)) })
      .where(eq(articles.id, articleId));
    const byDefault = await notRelevant(db);

    await db.transaction(async (tx) =>
      setParam(tx, { key: 'collection.notRelevantRetentionDays', value: 10, expectedVersion: 0 }),
    );
    const shortened = await notRelevant(db);

    expect(byDefault.items[0]?.deletionDueAt).toBe(hoursAgo(7) + 30 * DAY);
    expect(shortened.items[0]?.deletionDueAt).toBe(hoursAgo(7) + 10 * DAY);
  });

  it('[COL-36] gives the instant from which the purge deletes the article, not a millisecond sooner', async () => {
    const articleId = await article(100, ['below_threshold']);
    const page = await notRelevant(db);
    const due = page.items[0]?.deletionDueAt ?? NOW;
    const purgedAt = async (now: number) => {
      const { articleCount } = await db.transaction(async (tx) =>
        purgeExpired(tx, { now: toEpochMs(now) }),
      );
      return articleCount;
    };

    await expect(purgedAt(due - 1)).resolves.toBe(0);
    await expect(purgedAt(due)).resolves.toBe(1);
    await expect(articleFate(db, articleId)).resolves.toBeNull();
  });

  it('[COL-36] [CL-COL-08] gives no deletion instant to an attached article that holds a not-relevant reason', async () => {
    const articleId = await article(5, ['below_threshold']);
    await db
      .update(articles)
      .set({ processingStatus: 'attached', retentionClockStartedAt: null })
      .where(eq(articles.id, articleId));

    const page = await notRelevant(db);

    expect(page.items).toStrictEqual([expect.objectContaining({ articleId, deletionDueAt: null })]);
  });

  it('[CL-DET-01] filters by a reason, any of an article reasons matching it', async () => {
    const both = await article(3, ['no_fact', 'old_fact']);
    const other = await article(2, ['old_fact']);
    await article(1, ['below_threshold']);

    await expect(listedFor('no_fact')).resolves.toStrictEqual([both]);
    await expect(listedFor('old_fact')).resolves.toStrictEqual([other, both]);
  });

  it('[IHM-18] pages the not-relevant articles by display.listPageSize', async () => {
    await db.transaction(async (tx) =>
      setParam(tx, { key: 'display.listPageSize', value: 10, expectedVersion: 0 }),
    );
    const ids: number[] = [];
    for (let hours = 11; hours > 0; hours -= 1) {
      ids.push(await article(hours, ['no_followed_player']));
    }

    const first = await notRelevant(db);
    const second = await notRelevant(db, { page: 2 });

    const newestTen = ids.toReversed().slice(0, 10);
    expect(idsOf(first.items)).toStrictEqual(newestTen);
    expect(first).toMatchObject({ page: 1, hasNextPage: true });
    expect(idsOf(second.items)).toStrictEqual([ids[0]]);
    expect(second).toMatchObject({ page: 2, hasNextPage: false });
  });
});
