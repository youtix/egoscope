import { beforeEach, describe, expect, it } from 'vitest';

import { createTestDatabase } from '@/lib/db';
import { fixedClock, installFakeClock, toEpochMs, toIsoDate } from '@/lib/time';

import { DATABASE_TEST_TIMEOUT_MS } from '../timeouts';
import { insertArticle, insertCollectionRun, insertPressSource } from './collection';
import {
  insertArticleAttachment,
  insertArticlePart,
  insertClassificationFact,
  insertClassificationResult,
  insertDetectionRun,
  insertEventMark,
  insertEventStatusChange,
  insertExposureCount,
} from './detection';
import { insertDetectedEvent } from './events';
import { insertPlayer } from './players';
import { insertEventType } from './taxonomy';

import type { Database } from '@/lib/db';

const AT = toEpochMs(Date.UTC(2026, 10, 20, 8, 15));
const at = new Date(AT);

describe('the detection factories', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let playerId: string;
  let articleId: number;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    const restoreClock = installFakeClock(fixedClock(AT));
    await insertEventType(db);
    ({ id: playerId } = await insertPlayer(db));
    const { id: pressSourceId } = await insertPressSource(db);
    ({ id: articleId } = await insertArticle(db, { pressSourceId }));
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  it('writes a part queued now for its first classification, the model answer for it and a fact below the threshold, or the values given', async () => {
    const part = await insertArticlePart(db, { articleId, playerId });
    const result = await insertClassificationResult(db, { articlePartId: part.id });
    const fact = await insertClassificationFact(db, {
      classificationResultId: result.id,
      overrides: { detectionConfidence: 85, outcome: 'attached', notRelevantReason: null },
    });

    expect(part).toMatchObject({
      recognizedBy: 'prefilter',
      recognizedAt: at,
      status: 'pending',
      queueEntryKind: 'first_classification',
      queuedAt: at,
      cycleAttempts: 0,
      classificationFailedAt: null,
      notRelevantReason: null,
    });
    expect(result).toMatchObject({
      origin: 'model',
      userAction: null,
      classifiedAt: at,
      instructionsVersion: 'classification-v1',
      modelId: 'invented-model-small',
      attemptNumber: 1,
      validatedTypes: [],
    });
    await expect(
      insertClassificationFact(db, { classificationResultId: result.id }),
    ).resolves.toMatchObject({
      kind: 'validated_type',
      eventTypeId: 'media-storm',
      detectionConfidence: 40,
      novelty: 'new_fact',
      outcome: 'not_relevant',
      notRelevantReason: 'below_threshold',
    });
    expect(fact).toMatchObject({
      detectionConfidence: 85,
      outcome: 'attached',
      notRelevantReason: null,
    });
  });

  it('writes the attachment of the article to an event, its marks and dismissal, an exposure count and the counters of a run', async () => {
    const event = await insertDetectedEvent(db, { playerId });
    const part = await insertArticlePart(db, { articleId, playerId });
    const result = await insertClassificationResult(db, { articlePartId: part.id });
    const fact = await insertClassificationFact(db, {
      classificationResultId: result.id,
      overrides: { outcome: 'attached', notRelevantReason: null },
    });
    const run = await insertCollectionRun(db, { overrides: { taskKey: 'detection' } });

    await expect(
      insertArticleAttachment(db, {
        articleId,
        playerEventId: event.id,
        classificationFactId: fact.id,
      }),
    ).resolves.toMatchObject({ attachedAt: at, isReference: false });
    await expect(
      Promise.all([
        insertEventMark(db, { playerEventId: event.id }),
        insertEventMark(db, {
          playerEventId: event.id,
          overrides: { mark: 'description_to_review', status: 'lifted', resolvedAt: at },
        }),
      ]),
    ).resolves.toMatchObject([
      { mark: 'dating_to_verify', status: 'set', setAt: at, resolvedAt: null },
      { mark: 'description_to_review', status: 'lifted', resolvedAt: at },
    ]);
    await expect(insertEventStatusChange(db, { playerEventId: event.id })).resolves.toMatchObject({
      changedAt: at,
      toStatus: 'dismissed',
      dismissalReason: 'not_an_event',
      dismissalComment: null,
    });
    await expect(
      insertExposureCount(db, {
        playerId,
        countedOn: toIsoDate('2026-11-20'),
        overrides: { articleCount: 3 },
      }),
    ).resolves.toMatchObject({ countedOn: '2026-11-20', articleCount: 3 });
    await expect(insertDetectionRun(db, { taskRunId: run.id })).resolves.toMatchObject({
      taskRunId: run.id,
      articlesReceived: 0,
      eventsCreated: 0,
      quotaCallsLeft: null,
    });
  });
});
