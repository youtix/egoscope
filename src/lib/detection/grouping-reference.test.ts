import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import {
  articleAttachments,
  createTestDatabase,
  eventMarks,
  events,
  games,
  recalculationJobs,
} from '@/lib/db';
import { gameLog } from '@/lib/games';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertArticle,
  insertArticleAttachment,
  insertArticlePart,
  insertBoxScores,
  insertClassificationFact,
  insertClassificationResult,
  insertDetectedEvent,
  insertEventMark,
  insertEventSource,
  insertEventType,
  insertLeagueSeason,
  insertPlayer,
  insertPressSource,
  leaguePlayerId,
} from '@/lib/testing';
import { fixedClock, gameDayStart, installFakeClock, toEpochMs, toIsoDate } from '@/lib/time';

import {
  markDatingToVerify,
  refreshEvent,
  setMarks,
  setReferenceArticle,
} from './grouping-reference';

import type { Thresholds } from './grouping-reference';
import type { Database } from '@/lib/db';
import type { ReferenceDateRule } from '@/lib/events';
import type { EpochMs } from '@/lib/time';

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
// Friday 20 November 2026, 09:00 UTC, after every article of the file.
const NOW = toEpochMs(Date.UTC(2026, 10, 20, 9, 0));
// Tuesday 17 November 2026 at 14:00 and 11:00 UTC: the articles of CA-DET-15, collected
// before the clock.
const AT_14 = toEpochMs(Date.UTC(2026, 10, 17, 14, 0));
const AT_11 = toEpochMs(Date.UTC(2026, 10, 17, 11, 0));
const MEDIA_STORM = 'media-storm';
const PARIS = 'Europe/Paris';
const NO_THRESHOLD: Thresholds = new Map();
const TWO_IN_TWO: Thresholds = new Map([[MEDIA_STORM, { outlets: 2, days: 2 }]]);
const CLASSIFIED = { status: 'classified', queueEntryKind: null, queuedAt: null } as const;
const OWNER_RESULT = {
  origin: 'user',
  userAction: 'manual_classification',
  instructionsVersion: null,
  modelId: null,
  attemptNumber: null,
} as const;

describe('the refresh of a detected event', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  /** An article attached to the event, with its fact and the result that holds it. */
  type Attachment = Readonly<{
    at: EpochMs;
    precision?: 'exact' | 'approximate';
    outletName?: string;
    origin?: 'model' | 'user';
    confidence?: number | null;
    hint?: string | null;
    zone?: string | null;
    isReference?: boolean;
  }>;

  /** The event as grouping hands it to the refresh. */
  type Refreshed = Readonly<{ id: number; at: EpochMs; rule: ReferenceDateRule }>;

  let db: Database;
  let playerId: string;

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(NOW)));
    const database = await createTestDatabase();
    onTestFinished(database.close);
    ({ db } = database);
    await insertEventType(db);
    ({ id: playerId } = await insertPlayer(db));
  }, DATABASE_TEST_TIMEOUT_MS);

  /** A detected event of `player` dated at `at` by `rule`, with the confidence `confidence`. */
  async function eventAt(
    at: EpochMs,
    options: Readonly<{
      rule?: ReferenceDateRule;
      confidence?: number | null;
      player?: string;
    }> = {},
  ): Promise<Refreshed> {
    const { rule = 'earliest_source', confidence = null, player = playerId } = options;
    const { id } = await insertDetectedEvent(db, {
      playerId: player,
      overrides: {
        referenceAt: new Date(at),
        referenceDateRule: rule,
        detectionConfidence: confidence,
        createdAt: new Date(at),
        updatedAt: new Date(at),
      },
    });
    return { id, at, rule };
  }

  /** Attaches an article to the event through a fact of a result, and gives the article. */
  async function attach(event: Refreshed, attachment: Attachment, player = playerId) {
    const { id: pressSourceId } = await insertPressSource(db, {
      overrides: { outletTimeZone: attachment.zone ?? null },
    });
    const article = await insertArticle(db, {
      pressSourceId,
      overrides: {
        outletName: attachment.outletName ?? 'Harbor City Hoops Daily',
        retainedPublishedAt: new Date(attachment.at),
        retainedPublishedAtPrecision: attachment.precision ?? 'exact',
      },
    });
    const part = await insertArticlePart(db, {
      articleId: article.id,
      playerId: player,
      overrides: CLASSIFIED,
    });
    const result = await insertClassificationResult(db, {
      articlePartId: part.id,
      overrides: attachment.origin === 'user' ? OWNER_RESULT : {},
    });
    const fact = await insertClassificationFact(db, {
      classificationResultId: result.id,
      overrides: {
        outcome: 'attached',
        notRelevantReason: null,
        description: null,
        detectionConfidence: attachment.origin === 'user' ? null : (attachment.confidence ?? null),
        timingHintOn: attachment.hint ?? null,
      },
    });
    await insertArticleAttachment(db, {
      articleId: article.id,
      playerEventId: event.id,
      classificationFactId: fact.id,
      overrides: { isReference: attachment.isReference ?? false },
    });
    return article.id;
  }

  /** A source of the event that the owner supplied, published at 11:00. */
  const supplySourceOf11 = async (event: Refreshed, precision: 'exact' | 'approximate') =>
    insertEventSource(db, {
      playerEventId: event.id,
      overrides: {
        publicationDateOn: '2026-11-17',
        publicationAt: new Date(AT_11),
        publicationPrecision: precision,
      },
    });

  const refresh = async (event: Refreshed, thresholds = NO_THRESHOLD) =>
    db.transaction(async (tx) =>
      refreshEvent(
        tx,
        {
          playerEventId: event.id,
          eventTypeId: MEDIA_STORM,
          referenceDate: { at: event.at, precision: 'exact', rule: event.rule },
        },
        thresholds,
      ),
    );
  /** Runs the mark step alone on the event, as if dated at `reference`. */
  const markAt = async (event: Refreshed, reference: EpochMs) =>
    db.transaction(async (tx) =>
      markDatingToVerify(tx, { id: event.id, playerId, rowVersion: 1, reference }),
    );
  const stored = async (event: Refreshed) => {
    const [row] = await db.select().from(events).where(eq(events.id, event.id));
    return row;
  };
  const referenceArticles = async (event: Refreshed) => {
    const rows = await db
      .select({
        articleId: articleAttachments.articleId,
        isReference: articleAttachments.isReference,
      })
      .from(articleAttachments)
      .where(eq(articleAttachments.playerEventId, event.id));
    return rows.filter(({ isReference }) => isReference).map(({ articleId }) => articleId);
  };
  const marksOf = async (event: Refreshed) =>
    db
      .select({ mark: eventMarks.mark, status: eventMarks.status })
      .from(eventMarks)
      .where(eq(eventMarks.playerEventId, event.id))
      .orderBy(eventMarks.mark);
  const recalculations = async () =>
    db
      .select({
        scope: recalculationJobs.scope,
        cause: recalculationJobs.cause,
        playerIds: recalculationJobs.playerIds,
        eventTypeIds: recalculationJobs.eventTypeIds,
      })
      .from(recalculationJobs)
      .orderBy(recalculationJobs.id);

  /** The first game of the player's team on `day`, US Eastern, or after it. */
  const gameFrom = async (day: string, player = playerId) => {
    const start = gameDayStart(toIsoDate(day));
    const [first] = await gameLog(db, player, toEpochMs(start - 1));
    if (first === undefined) {
      throw new Error(`No game of the league on ${day} or after.`);
    }
    return first;
  };

  it('[DET-30] [DET-31] [CA-DET-15] moves the reference to an article of 11:00 attached after one of 14:00', async () => {
    const event = await eventAt(AT_14);
    await attach(event, { at: AT_14, isReference: true });
    const earlier = await attach(event, { at: AT_11 });
    await refresh(event);
    expect(await stored(event)).toMatchObject({
      referenceAt: new Date(AT_11),
      referenceDatePrecision: 'exact',
      referenceDateRule: 'earliest_source',
      rowVersion: 2,
    });
    expect(await referenceArticles(event)).toStrictEqual([earlier]);
    expect(await marksOf(event)).toStrictEqual([]);
  });

  it('[DET-30] [DET-31] gives the moved reference the precision of its new reference article', async () => {
    const event = await eventAt(AT_14);
    await attach(event, { at: AT_14, isReference: true });
    const earlier = await attach(event, { at: AT_11, precision: 'approximate' });
    await refresh(event);
    expect(await stored(event)).toMatchObject({
      referenceAt: new Date(AT_11),
      referenceDatePrecision: 'approximate',
    });
    expect(await referenceArticles(event)).toStrictEqual([earlier]);
  });

  it('[DET-31] never moves the reference later by itself', async () => {
    const event = await eventAt(AT_14);
    await attach(event, { at: toEpochMs(AT_14 + 2 * HOUR_MS) });
    await refresh(event);
    expect(await stored(event)).toMatchObject({ referenceAt: new Date(AT_14), rowVersion: 1 });
    expect(await referenceArticles(event)).toStrictEqual([]);
  });

  it('[DET-31] [SEN-34] records one recalculation of the player’s type when the reference moves, none when it stays', async () => {
    const steady = await eventAt(AT_14, { confidence: 60 });
    await attach(steady, { at: AT_14, confidence: 90, isReference: true });
    await attach(steady, { at: toEpochMs(AT_14 + HOUR_MS) });
    await refresh(steady);
    // The confidence moved, the reference did not: no recalculation.
    expect(await stored(steady)).toMatchObject({ detectionConfidence: 90, rowVersion: 2 });
    expect(await recalculations()).toStrictEqual([]);
    const moved = await eventAt(AT_14);
    await attach(moved, { at: AT_14, isReference: true });
    await attach(moved, { at: AT_11 });
    await refresh(moved);
    expect(await recalculations()).toStrictEqual([
      {
        scope: 'event_or_case_change',
        cause: 'event_corrected_or_removed',
        playerIds: [playerId],
        eventTypeIds: [MEDIA_STORM],
      },
    ]);
  });

  it('[CL-DET-27] dates an event of a coverage threshold at the article that now meets it', async () => {
    const event = await eventAt(toEpochMs(AT_11 + DAY_MS), { rule: 'coverage_threshold' });
    await attach(event, { at: AT_11, outletName: 'Outlet A' });
    await attach(event, {
      at: toEpochMs(AT_11 + DAY_MS),
      outletName: 'Outlet B',
      isReference: true,
    });
    const meeting = await attach(event, { at: AT_14, outletName: 'Outlet C' });
    await refresh(event, TWO_IN_TWO);
    // The earliest article, of 11:00, meets no threshold alone: the second outlet comes at 14:00.
    expect(await stored(event)).toMatchObject({ referenceAt: new Date(AT_14) });
    expect(await referenceArticles(event)).toStrictEqual([meeting]);
  });

  it('[DET-30] dates by the earliest article once the type has no threshold any more', async () => {
    const event = await eventAt(AT_14, { rule: 'coverage_threshold' });
    const earliest = await attach(event, { at: AT_11, outletName: 'Outlet A' });
    await refresh(event, NO_THRESHOLD);
    expect(await stored(event)).toMatchObject({
      referenceAt: new Date(AT_11),
      referenceDateRule: 'coverage_threshold',
    });
    expect(await referenceArticles(event)).toStrictEqual([earliest]);
  });

  it('[DET-30] [CL-DET-27] dates by the earliest article an event created without its threshold, though its type has one', async () => {
    // An owner's event skips the coverage wait: its articles, of one outlet, never meet two.
    const event = await eventAt(AT_14);
    await attach(event, { at: AT_14, outletName: 'Outlet A', isReference: true });
    const earliest = await attach(event, { at: AT_11, outletName: 'Outlet A' });
    await refresh(event, TWO_IN_TWO);
    expect(await stored(event)).toMatchObject({
      referenceAt: new Date(AT_11),
      referenceDateRule: 'earliest_source',
    });
    expect(await referenceArticles(event)).toStrictEqual([earliest]);
  });

  it('[CL-DET-07] keeps the highest confidence of the model’s facts, the origin following them', async () => {
    const mixed = await eventAt(AT_14, { confidence: 70 });
    await attach(mixed, { at: AT_14, confidence: 70, isReference: true });
    await attach(mixed, { at: toEpochMs(AT_14 + HOUR_MS), confidence: 85 });
    await attach(mixed, { at: toEpochMs(AT_14 + 2 * HOUR_MS), origin: 'user' });
    await refresh(mixed);
    expect(await stored(mixed)).toMatchObject({
      detectionConfidence: 85,
      classificationOrigin: 'model',
    });
    const owners = await eventAt(AT_14, { confidence: 60 });
    await attach(owners, { at: AT_14, origin: 'user', isReference: true });
    await refresh(owners);
    expect(await stored(owners)).toMatchObject({
      detectionConfidence: null,
      classificationOrigin: 'user',
    });
    // A model's fact without a confidence gives none, never a zero.
    const unrated = await eventAt(AT_14, { confidence: 60 });
    await attach(unrated, { at: AT_14, isReference: true });
    await refresh(unrated);
    expect(await stored(unrated)).toMatchObject({
      detectionConfidence: null,
      classificationOrigin: 'model',
    });
  });

  it.each([
    ['of 14:00', AT_14],
    ['of the same 11:00', AT_11],
  ])(
    '[DET-31] [DET-48] moves nothing on an event dated 11:00 by its owner’s source, at a new article %s',
    async (_name, at) => {
      const event = await eventAt(AT_11);
      await supplySourceOf11(event, 'exact');
      await attach(event, { at });
      await refresh(event);
      expect(await stored(event)).toMatchObject({ referenceAt: new Date(AT_11), rowVersion: 1 });
      expect(await referenceArticles(event)).toStrictEqual([]);
      expect(await recalculations()).toStrictEqual([]);
    },
  );

  it('[DET-47] [DET-48] moves an event of a coverage threshold to its owner’s earlier source, its rule kept and no article its reference', async () => {
    const event = await eventAt(AT_14, { rule: 'coverage_threshold' });
    await attach(event, { at: toEpochMs(AT_14 - HOUR_MS), outletName: 'Outlet A' });
    await attach(event, { at: AT_14, outletName: 'Outlet B', isReference: true });
    await supplySourceOf11(event, 'approximate');
    await refresh(event, TWO_IN_TWO);
    expect(await stored(event)).toMatchObject({
      referenceAt: new Date(AT_11),
      referenceDatePrecision: 'approximate',
      referenceDateRule: 'coverage_threshold',
    });
    expect(await referenceArticles(event)).toStrictEqual([]);
    expect(await recalculations()).toHaveLength(1);
  });

  it('[DET-31] [DET-48] moves an event dated by its owner’s source to an article of 10:00, its new reference article', async () => {
    const event = await eventAt(AT_11);
    await supplySourceOf11(event, 'exact');
    const at = toEpochMs(AT_11 - HOUR_MS);
    const earlier = await attach(event, { at });
    await refresh(event);
    expect(await stored(event)).toMatchObject({ referenceAt: new Date(at) });
    expect(await referenceArticles(event)).toStrictEqual([earlier]);
    expect(await recalculations()).toHaveLength(1);
  });

  it('[DET-47] [DET-48] leaves an event without a reference article, another event keeping its own', async () => {
    const event = await eventAt(AT_14);
    await attach(event, { at: AT_14, isReference: true });
    const other = await eventAt(AT_14);
    const kept = await attach(other, { at: AT_14, isReference: true });
    await db.transaction(async (tx) => setReferenceArticle(tx, event.id, null));
    expect(await referenceArticles(event)).toStrictEqual([]);
    expect(await referenceArticles(other)).toStrictEqual([kept]);
  });

  it('[DET-21] [CL-DET-10] sets marks one after another, a mark lifted before staying lifted', async () => {
    const event = await eventAt(AT_14);
    await insertEventMark(db, {
      playerEventId: event.id,
      overrides: {
        mark: 'possible_historical_duplicate',
        status: 'lifted',
        resolvedAt: new Date(NOW),
      },
    });
    await db.transaction(async (tx) =>
      setMarks(tx, { id: event.id, rowVersion: 1 }, [
        'description_to_review',
        'possible_historical_duplicate',
      ]),
    );
    expect(await marksOf(event)).toStrictEqual([
      { mark: 'description_to_review', status: 'set' },
      { mark: 'possible_historical_duplicate', status: 'lifted' },
    ]);
    expect(await stored(event)).toMatchObject({ rowVersion: 2 });
  });

  describe('the mark « datation à vérifier »', () => {
    beforeEach(async () => {
      await insertLeagueSeason(db, '2026-27');
      await insertBoxScores(db, { playerId, source: 'p01', season: '2026-27' });
    }, DATABASE_TEST_TIMEOUT_MS);

    it('[DET-32] [CA-DET-16] marks an event dated Tuesday 15:00 Paris time whose article says Sunday, after a Monday game', async () => {
      const monday = await gameFrom('2026-11-16');
      expect(monday.game.gameDayOn).toBe('2026-11-16');
      // Tuesday 17 November 2026, 15:00 Paris time.
      const tuesday = toEpochMs(Date.UTC(2026, 10, 17, 14, 0));
      const event = await eventAt(tuesday);
      await attach(event, { at: tuesday, hint: '2026-11-15', zone: PARIS, isReference: true });
      await refresh(event);
      expect(await marksOf(event)).toStrictEqual([{ mark: 'dating_to_verify', status: 'set' }]);
    });

    it('[CL-DET-06] reads the hint at 00:00 in the outlet’s zone, in US Eastern time without one', async () => {
      // Friday's game starts on Saturday 14 November at 00:30 UTC, before 00:00 Saturday in New York.
      const friday = await gameFrom('2026-11-13');
      expect(friday.game.scheduledStartAt).toBe(Date.UTC(2026, 10, 14, 0, 30));
      const sunday = toEpochMs(Date.UTC(2026, 10, 15, 14, 0));
      const inParis = await eventAt(sunday);
      await attach(inParis, { at: sunday, hint: '2026-11-14', zone: PARIS, isReference: true });
      const inNewYork = await eventAt(sunday);
      await attach(inNewYork, { at: sunday, hint: '2026-11-14', isReference: true });
      await refresh(inParis);
      await refresh(inNewYork);
      expect(await marksOf(inParis)).toStrictEqual([{ mark: 'dating_to_verify', status: 'set' }]);
      expect(await marksOf(inNewYork)).toStrictEqual([]);
    });

    it('[CL-DET-06] takes the earliest hint of the attached facts', async () => {
      const sunday = toEpochMs(Date.UTC(2026, 10, 15, 14, 0));
      const event = await eventAt(sunday);
      await attach(event, { at: sunday, hint: '2026-11-15', zone: PARIS, isReference: true });
      await attach(event, { at: toEpochMs(sunday + HOUR_MS), hint: '2026-11-14', zone: PARIS });
      await refresh(event);
      expect(await marksOf(event)).toStrictEqual([{ mark: 'dating_to_verify', status: 'set' }]);
    });

    it('[CL-DET-06] counts a game that starts at 00:00 of the hint’s day', async () => {
      const friday = await gameFrom('2026-11-13');
      const midnight = gameDayStart(toIsoDate('2026-11-13'));
      await db
        .update(games)
        .set({ scheduledStartAt: new Date(midnight) })
        .where(eq(games.id, friday.game.id));
      const event = await eventAt(toEpochMs(Date.UTC(2026, 10, 13, 14, 0)));
      await attach(event, { at: event.at, hint: '2026-11-13', isReference: true });
      await refresh(event);
      expect(await marksOf(event)).toStrictEqual([{ mark: 'dating_to_verify', status: 'set' }]);
    });

    it('[CL-DET-06] leaves out a game that starts 1 ms before 00:00 of the hint’s day', async () => {
      const friday = await gameFrom('2026-11-13');
      const midnight = gameDayStart(toIsoDate('2026-11-13'));
      await db
        .update(games)
        .set({ scheduledStartAt: new Date(midnight - 1) })
        .where(eq(games.id, friday.game.id));
      const event = await eventAt(toEpochMs(Date.UTC(2026, 10, 13, 14, 0)));
      await attach(event, { at: event.at, hint: '2026-11-13', isReference: true });
      await refresh(event);
      expect(await marksOf(event)).toStrictEqual([]);
    });

    it('[DET-32] judges the mark on the reference date as it moves, before the game', async () => {
      const monday = await gameFrom('2026-11-16');
      const start = monday.game.scheduledStartAt;
      const event = await eventAt(toEpochMs(start + HOUR_MS));
      await attach(event, { at: event.at, hint: '2026-11-16', isReference: true });
      await attach(event, { at: toEpochMs(start - HOUR_MS) });
      await refresh(event);
      expect(await stored(event)).toMatchObject({ referenceAt: new Date(start - HOUR_MS) });
      expect(await marksOf(event)).toStrictEqual([]);
    });

    it('[DET-32] leaves unmarked an event dated at the very start of the game', async () => {
      const monday = await gameFrom('2026-11-16');
      const event = await eventAt(toEpochMs(monday.game.scheduledStartAt));
      await attach(event, { at: event.at, hint: '2026-11-16', isReference: true });
      await refresh(event);
      expect(await marksOf(event)).toStrictEqual([]);
    });

    it('[DET-32] [DET-47] judges the mark from the event alone, at the reference instant it is given', async () => {
      const monday = await gameFrom('2026-11-16');
      const start = monday.game.scheduledStartAt;
      const after = await eventAt(AT_14);
      await attach(after, { at: AT_14, hint: '2026-11-15', zone: PARIS });
      const atStart = await eventAt(AT_14);
      await attach(atStart, { at: AT_14, hint: '2026-11-15', zone: PARIS });
      await markAt(after, toEpochMs(start + 1));
      await markAt(atStart, start);
      expect(await marksOf(after)).toStrictEqual([{ mark: 'dating_to_verify', status: 'set' }]);
      expect(await marksOf(atStart)).toStrictEqual([]);
    });

    it('[DET-32] [CL-DET-06] marks a game of his team that he did not play', async () => {
      const released = leaguePlayerId('p08');
      await insertPlayer(db, { source: 'p08' });
      await insertBoxScores(db, { playerId: released, source: 'p08', season: '2026-27' });
      const skipped = await gameFrom('2026-10-29', released);
      expect([skipped.game.gameDayOn, skipped.participation]).toStrictEqual([
        '2026-10-29',
        'not_played',
      ]);
      const event = await eventAt(toEpochMs(Date.UTC(2026, 9, 30, 14, 0)), { player: released });
      await attach(event, { at: event.at, hint: '2026-10-29', isReference: true }, released);
      await refresh(event);
      expect(await marksOf(event)).toStrictEqual([{ mark: 'dating_to_verify', status: 'set' }]);
    });
  });
});
