import { asc } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import {
  articleAttachments,
  articleParts,
  articles,
  classificationFacts,
  classificationResults,
  createTestDatabase,
  events,
  exposureCounts,
} from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertArticle,
  insertArticleAttachment,
  insertArticlePart,
  insertClassificationFact,
  insertClassificationResult,
  insertDetectedEvent,
  insertEventType,
  insertExposureCount,
  insertPlayer,
  insertPressSource,
  leaguePlayerId,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs, toIsoDate } from '@/lib/time';

import { moveEventToPlayer } from './player-parts';

import type {
  ArticlePartRow,
  ClassificationFactRow,
  ClassificationResultRow,
  NewArticlePartRow,
  NewClassificationFactRow,
  NewClassificationResultRow,
} from './types';
import type { Database } from '@/lib/db';

const HOUR_MS = 3_600_000;
// Friday 20 November 2026, the clock of the seeded rows; the owner corrects the next days.
const NOW = toEpochMs(Date.UTC(2026, 10, 20, 18, 0));
const CORRECTED_AT = toEpochMs(Date.UTC(2026, 10, 21, 9, 30));
const CORRECTED_AGAIN_AT = toEpochMs(Date.UTC(2026, 10, 22, 7, 15));
const hoursBefore = (hours: number) => new Date(NOW - hours * HOUR_MS);

const FEUD = 'public-feud';
const FORMER = leaguePlayerId('p01');
const NEW = leaguePlayerId('p02');
const THIRD = leaguePlayerId('p03');

const CLASSIFIED = { status: 'classified', queueEntryKind: null, queuedAt: null } as const;
// The outcomes of a fact; the factory's own is not relevant, below the detection threshold.
const ATTACHED = { outcome: 'attached', notRelevantReason: null, description: null } as const;
const SUPERSEDED = { outcome: 'superseded', notRelevantReason: null, description: null } as const;
const WAITING = { notRelevantReason: 'below_coverage_threshold' } as const;
const LINKED = {
  kind: 'known_entry',
  eventTypeId: FEUD,
  detectionConfidence: null,
  description: null,
  novelty: null,
  outcome: 'linked_to_proposal',
  notRelevantReason: null,
} as const;
const designating = (eventId: number) =>
  ({ novelty: 'known_event', designatedEventId: eventId }) as const;

// To whom and when the owner corrects the event, but for a second correction.
const FIRST_CORRECTION = { playerId: NEW, correctedAt: CORRECTED_AT };

/** The part `id` that a correction creates for a player whom the article did not name. */
const createdPart = (
  articleId: number,
  id: number | undefined,
  { playerId, correctedAt } = FIRST_CORRECTION,
) => ({
  id,
  articleId,
  playerId,
  recognizedBy: 'owner',
  recognizedAt: new Date(correctedAt),
  status: 'classified',
  queueEntryKind: null,
  queuedAt: null,
  cycleAttempts: 0,
  classificationFailedAt: null,
  notRelevantReason: null,
});

/** The result as a correction leaves it in the part `articlePartId`. */
const movedTo = (
  row: ClassificationResultRow,
  articlePartId: number | undefined,
  correctedAt = CORRECTED_AT,
) => ({ ...row, articlePartId, playerCorrectedAt: new Date(correctedAt) });

/** The fact once it sits under the result `classificationResultId`. */
const under = (row: ClassificationFactRow, classificationResultId: number | undefined) => ({
  ...row,
  classificationResultId,
});

describe('moveEventToPlayer', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let pressSourceId: number;
  // The event that the owner corrects, and another event of the former player.
  let eventId: number;
  let otherEventId: number;

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(NOW)));
    const database = await createTestDatabase();
    onTestFinished(database.close);
    ({ db } = database);
    await insertEventType(db);
    await insertEventType(db, { id: FEUD, name: 'Public feud' });
    for (const source of ['p01', 'p02', 'p03'] as const) {
      await insertPlayer(db, { source });
    }
    ({ id: pressSourceId } = await insertPressSource(db));
    ({ id: eventId } = await insertDetectedEvent(db, { playerId: FORMER }));
    ({ id: otherEventId } = await insertDetectedEvent(db, { playerId: FORMER }));
  }, DATABASE_TEST_TIMEOUT_MS);

  const article = async () => {
    const { id } = await insertArticle(db, {
      pressSourceId,
      overrides: { processingStatus: 'attached' },
    });
    return id;
  };

  /** A part of the article for the player, classified unless `overrides` says otherwise. */
  const part = async (
    articleId: number,
    playerId: string,
    overrides: Partial<NewArticlePartRow> = CLASSIFIED,
  ) => insertArticlePart(db, { articleId, playerId, overrides });

  const result = async (
    { id: articlePartId }: ArticlePartRow,
    overrides: Partial<NewClassificationResultRow> = {},
  ) => insertClassificationResult(db, { articlePartId, overrides });

  const fact = async (
    { id: classificationResultId }: ClassificationResultRow,
    overrides: Partial<NewClassificationFactRow> = {},
  ) => insertClassificationFact(db, { classificationResultId, overrides });

  /** A fact of the result that attached the article of the part to the event `playerEventId`. */
  const attachedFact = async (
    { articleId }: ArticlePartRow,
    ofResult: ClassificationResultRow,
    playerEventId: number,
  ) => {
    const row = await fact(ofResult, ATTACHED);
    await insertArticleAttachment(db, { articleId, playerEventId, classificationFactId: row.id });
    return row;
  };

  /** A fact of the result attached to the other event, though it designates the corrected one. */
  const attachedElsewhere = async (
    { articleId }: ArticlePartRow,
    ofResult: ClassificationResultRow,
  ) => {
    const row = await fact(ofResult, { ...ATTACHED, ...designating(eventId) });
    const attachment = { articleId, playerEventId: otherEventId, classificationFactId: row.id };
    await insertArticleAttachment(db, attachment);
    return row;
  };

  /** An article whose former player's part holds one result, whose only fact attached the event. */
  const attachedArticle = async (provenance: Partial<NewClassificationResultRow> = {}) => {
    const formerPart = await part(await article(), FORMER);
    const moved = await result(formerPart, provenance);
    const attaching = await attachedFact(formerPart, moved, eventId);
    return { articleId: formerPart.articleId, formerPart, moved, attaching };
  };

  /** Every row that the correction may write or must leave, each table in ascending id. */
  const rows = async () => ({
    parts: await db.select().from(articleParts).orderBy(asc(articleParts.id)),
    results: await db.select().from(classificationResults).orderBy(asc(classificationResults.id)),
    facts: await db.select().from(classificationFacts).orderBy(asc(classificationFacts.id)),
    attachments: await db.select().from(articleAttachments).orderBy(asc(articleAttachments.id)),
    events: await db.select().from(events).orderBy(asc(events.id)),
    exposure: await db.select().from(exposureCounts).orderBy(asc(exposureCounts.playerId)),
    articles: await db
      .select({
        id: articles.id,
        status: articles.processingStatus,
        reasons: articles.notRelevantReasons,
      })
      .from(articles)
      .orderBy(asc(articles.id)),
  });

  const move = async (fromPlayerId = FORMER, toPlayerId = NEW, correctedAt = CORRECTED_AT) =>
    db.transaction(async (tx) =>
      moveEventToPlayer(tx, { eventId, fromPlayerId, toPlayerId, correctedAt }),
    );

  it('[DET-47] [DET-53] [CL-DET-14] moves the attaching result with its provenance to a part created for the new player, and removes the emptied part', async () => {
    await insertExposureCount(db, { playerId: NEW, countedOn: toIsoDate('2026-11-20') });
    const { articleId, moved } = await attachedArticle({
      classifiedAt: hoursBefore(5),
      instructionsVersion: 'classification-v3',
      modelId: 'workersAi/invented-model',
      attemptNumber: 2,
      validatedTypes: [{ eventTypeId: 'media-storm', sheetVersion: 4 }],
    });
    const before = await rows();
    await move();
    const after = await rows();
    expect(after).toStrictEqual({
      ...before,
      parts: [createdPart(articleId, after.parts[0]?.id)],
      results: [movedTo(moved, after.parts[0]?.id)],
      articles: [{ id: articleId, status: 'attached', reasons: [] }],
    });
  });

  it('[DET-53] [CL-DET-07] keeps a result of the owner as it is, and writes no other of that origin', async () => {
    const { moved } = await attachedArticle({
      origin: 'user',
      userAction: 'rescue',
      instructionsVersion: null,
      modelId: null,
      attemptNumber: null,
    });
    await move();
    const { parts, results } = await rows();
    expect(results).toStrictEqual([movedTo(moved, parts[0]?.id)]);
    expect(results[0]).toMatchObject({ origin: 'user', userAction: 'rescue' });
  });

  it('[DET-47] leaves a pending part of the new player in its place in the queue', async () => {
    const { articleId, moved } = await attachedArticle();
    const pending = await part(articleId, NEW, {
      queueEntryKind: 'owner_request',
      queuedAt: hoursBefore(3),
      recognizedAt: hoursBefore(9),
      cycleAttempts: 2,
      classificationFailedAt: hoursBefore(1),
    });
    await move();
    const { parts, results } = await rows();
    expect(parts).toStrictEqual([pending]);
    expect(results).toStrictEqual([movedTo(moved, pending.id)]);
  });

  it('[DET-47] keeps a classified part of the new player with its own results', async () => {
    const { articleId, moved } = await attachedArticle();
    const classified = await part(articleId, NEW);
    const own = await result(classified);
    const ownFact = await fact(own);
    await move();
    const after = await rows();
    expect(after.parts).toStrictEqual([classified]);
    expect(after.results).toStrictEqual([movedTo(moved, classified.id), own]);
    expect(after.facts).toContainEqual(ownFact);
    expect(after.articles[0]?.reasons).toStrictEqual(['below_threshold']);
  });

  it.each([
    ['a closed part', { ...CLASSIFIED, status: 'closed', notRelevantReason: 'no_followed_player' }],
    ['a part classified without a fact', { ...CLASSIFIED, notRelevantReason: 'no_fact' }],
  ] as const)(
    '[DET-47] [CL-DET-01] classifies %s of the new player and clears its reason',
    async (_, overrides) => {
      const { articleId } = await attachedArticle();
      const reasoned = await part(articleId, NEW, overrides);
      await move();
      const after = await rows();
      expect(after.parts).toStrictEqual([
        { ...reasoned, status: 'classified', notRelevantReason: null },
      ]);
      expect(after.articles).toStrictEqual([{ id: articleId, status: 'attached', reasons: [] }]);
    },
  );

  it('[DET-47] [DET-53] leaves the facts about anything else in the former part, under one result of the same provenance and mark', async () => {
    const { formerPart, moved, attaching } = await attachedArticle({
      classifiedAt: hoursBefore(5),
      attemptNumber: 2,
      validatedTypes: [{ eventTypeId: 'media-storm', sheetVersion: 4 }],
      // An earlier correction, whose mark the result left behind keeps.
      playerCorrectedAt: hoursBefore(3),
    });
    const elsewhere = await attachedElsewhere(formerPart, moved);
    const linked = await fact(moved, LINKED);
    // Facts of the same result that concern the event go with it.
    const designates = await fact(moved, designating(eventId));
    const superseded = await fact(moved, { ...SUPERSEDED, supersededIntoEventId: eventId });
    const before = await rows();
    await move();
    const after = await rows();
    const copy = after.results[1];
    expect(after.results).toStrictEqual([
      movedTo(moved, after.parts[1]?.id),
      { ...moved, id: copy?.id },
    ]);
    expect(after.parts).toStrictEqual([
      formerPart,
      createdPart(formerPart.articleId, after.parts[1]?.id),
    ]);
    expect(after.facts).toStrictEqual([
      attaching,
      under(elsewhere, copy?.id),
      under(linked, copy?.id),
      designates,
      superseded,
    ]);
    expect(after.attachments).toStrictEqual(before.attachments);
  });

  it('[CL-DET-03] [CL-DET-27] clears the earlier results of the former part of their answers, and the current one of what names the event', async () => {
    const { articleId, formerPart, moved, attaching } = await attachedArticle({
      classifiedAt: hoursBefore(4),
    });
    // The current result is the last by its instant, though not by its identifier.
    const current = await result(formerPart, { classifiedAt: hoursBefore(1) });
    await fact(current, { ...SUPERSEDED, supersededIntoEventId: eventId });
    await fact(current, designating(eventId));
    const keptBelow = await fact(current);
    const keptSuperseded = await fact(current, {
      ...SUPERSEDED,
      supersededIntoEventId: otherEventId,
    });
    const answered = await result(formerPart, { classifiedAt: hoursBefore(3) });
    await fact(answered, SUPERSEDED);
    await fact(answered);
    const earlier = await result(formerPart, { classifiedAt: hoursBefore(2) });
    await fact(earlier);
    const waiting = await fact(earlier, WAITING);
    const elsewhere = await attachedFact(formerPart, earlier, otherEventId);
    const linked = await fact(earlier, LINKED);
    await move();
    const after = await rows();
    expect(after.parts).toStrictEqual([formerPart, createdPart(articleId, after.parts[1]?.id)]);
    expect(after.results).toStrictEqual([movedTo(moved, after.parts[1]?.id), current, earlier]);
    expect(after.facts).toStrictEqual([
      attaching,
      keptBelow,
      keptSuperseded,
      waiting,
      elsewhere,
      linked,
    ]);
  });

  it('[CL-DET-03] keeps a fact of the current result attached to another event, though it designates the event', async () => {
    const { formerPart, moved, attaching } = await attachedArticle({
      classifiedAt: hoursBefore(2),
    });
    const current = await result(formerPart);
    const elsewhere = await attachedElsewhere(formerPart, current);
    await move();
    const after = await rows();
    expect(after.results).toStrictEqual([movedTo(moved, after.parts[1]?.id), current]);
    expect(after.facts).toStrictEqual([attaching, elsewhere]);
  });

  it('[CL-DET-03] ranks the facts left behind by an earlier attaching result as earlier, even at the instant of the current one', async () => {
    const { formerPart, moved, attaching } = await attachedArticle();
    await fact(moved);
    const current = await result(formerPart);
    const kept = await fact(current);
    await move();
    const after = await rows();
    expect(after.results).toStrictEqual([movedTo(moved, after.parts[1]?.id), current]);
    expect(after.facts).toStrictEqual([attaching, kept]);
  });

  it('[CL-DET-03] treats every other result as an earlier one once the current result has moved whole', async () => {
    const { articleId, formerPart, moved, attaching } = await attachedArticle();
    const last = await result(formerPart, { classifiedAt: hoursBefore(2) });
    await fact(last);
    await move();
    const after = await rows();
    expect(after.parts).toStrictEqual([createdPart(articleId, after.parts[0]?.id)]);
    expect(after.results).toStrictEqual([movedTo(moved, after.parts[0]?.id)]);
    expect(after.facts).toStrictEqual([attaching]);
  });

  it('[DET-47] deletes the former part whose only other result is a current answer without a fact', async () => {
    const { articleId, formerPart, moved } = await attachedArticle({
      classifiedAt: hoursBefore(2),
    });
    await result(formerPart);
    await move();
    const after = await rows();
    expect(after.parts).toStrictEqual([createdPart(articleId, after.parts[0]?.id)]);
    expect(after.results).toStrictEqual([movedTo(moved, after.parts[0]?.id)]);
  });

  it('[DET-47] keeps a pending part of the former player that holds no result any more', async () => {
    const articleId = await article();
    const pending = await part(articleId, FORMER, { queueEntryKind: 'owner_request' });
    const moved = await result(pending);
    await attachedFact(pending, moved, eventId);
    await move();
    const after = await rows();
    expect(after.parts).toStrictEqual([pending, createdPart(articleId, after.parts[1]?.id)]);
    expect(after.results).toStrictEqual([movedTo(moved, after.parts[1]?.id)]);
  });

  it('[DET-47] moves the event on each of its articles, and touches no third player and no other article', async () => {
    const first = await attachedArticle();
    const thirdPart = await part(first.articleId, THIRD);
    const thirdResult = await result(thirdPart);
    const thirdFacts = [
      await fact(thirdResult, { ...SUPERSEDED, supersededIntoEventId: eventId }),
      await fact(thirdResult, designating(eventId)),
    ];
    const thirdEmptyResult = await result(thirdPart);
    const second = await attachedArticle();
    const thirdEmptyPart = await part(second.articleId, THIRD);
    const pending = await part(second.articleId, NEW, {});
    // A below-threshold answer that designates the event on an article that does not source it.
    const unattachedPart = await part(await article(), FORMER);
    const unattachedResult = await result(unattachedPart);
    const unattachedFact = await fact(unattachedResult, designating(eventId));
    const before = await rows();
    await move();
    const after = await rows();
    expect(after).toStrictEqual({
      ...before,
      parts: [
        thirdPart,
        thirdEmptyPart,
        pending,
        unattachedPart,
        createdPart(first.articleId, after.parts[4]?.id),
      ],
      results: [
        movedTo(first.moved, after.parts[4]?.id),
        thirdResult,
        thirdEmptyResult,
        movedTo(second.moved, pending.id),
        unattachedResult,
      ],
      facts: [first.attaching, ...thirdFacts, second.attaching, unattachedFact],
      articles: [
        { id: first.articleId, status: 'attached', reasons: ['below_threshold'] },
        { id: second.articleId, status: 'attached', reasons: [] },
        { id: unattachedPart.articleId, status: 'attached', reasons: [] },
      ],
    });
  });

  it('[DET-47] [DET-53] moves the result again, with the new instant, at a second correction', async () => {
    const { articleId, formerPart, moved, attaching } = await attachedArticle();
    const linked = await fact(moved, LINKED);
    await move();
    await move(NEW, THIRD, CORRECTED_AGAIN_AT);
    const after = await rows();
    const copy = after.results[1];
    expect(after.parts).toStrictEqual([
      formerPart,
      createdPart(articleId, after.parts[1]?.id, {
        playerId: THIRD,
        correctedAt: CORRECTED_AGAIN_AT,
      }),
    ]);
    expect(after.results).toStrictEqual([
      movedTo(moved, after.parts[1]?.id, CORRECTED_AGAIN_AT),
      { ...moved, id: copy?.id },
    ]);
    expect(after.facts).toStrictEqual([attaching, under(linked, copy?.id)]);
  });

  it('[DET-47] throws on an attaching result outside the parts of the former player, and leaves every row as it was', async () => {
    await attachedArticle();
    const strayPart = await part(await article(), THIRD);
    const stray = await result(strayPart);
    await attachedFact(strayPart, stray, eventId);
    const before = await rows();
    await expect(move()).rejects.toThrow(
      `The result ${String(stray.id)} that attached the event ${String(eventId)} is not in a part of its former player.`,
    );
    expect(await rows()).toStrictEqual(before);
  });

  it('[DET-47] throws on an event with no attached article', async () => {
    await expect(move()).rejects.toThrow(
      `The corrected event ${String(eventId)} has no attached article.`,
    );
  });
});
