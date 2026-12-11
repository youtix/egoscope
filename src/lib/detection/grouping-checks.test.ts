import { eq, inArray } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import {
  articleParts,
  articles,
  classificationFacts,
  classificationResults,
  createTestDatabase,
} from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertArticle,
  insertArticleAttachment,
  insertArticlePart,
  insertClassificationFact,
  insertClassificationResult,
  insertDetectedEvent,
  insertEventSource,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertPlayer,
  insertPressSource,
  insertRequest,
  insertWithdrawalFingerprint,
  leaguePlayerId,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import {
  eraseMatchedResults,
  historicalCheck,
  matchesFingerprint,
  recomputeStatuses,
} from './grouping-checks';

import type { Database } from '@/lib/db';

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
// Friday 20 November 2026: the clock, and the would-be event's instant at 14:00 UTC.
const NOW = toEpochMs(Date.UTC(2026, 10, 20, 18, 0));
const AT = toEpochMs(Date.UTC(2026, 10, 20, 14, 0));
const MEDIA_STORM = 'media-storm';
const FEUD = 'public-feud';
const WINDOW_DAYS = 2;
const STORM_LINK = 'https://news.example.com/media-storm';
const CLASSIFIED = { status: 'classified', queueEntryKind: null, queuedAt: null } as const;
const WAITING = { notRelevantReason: 'below_coverage_threshold' } as const;
// An identifier that no article of the test holds.
const UNKNOWN_ARTICLE_ID = 999_999;

describe('the checks before an event is created', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let pressSourceId: number;
  let originImportId: number;
  const playerId = leaguePlayerId('p01');
  const otherPlayerId = leaguePlayerId('p02');

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(NOW)));
    const database = await createTestDatabase();
    onTestFinished(database.close);
    ({ db } = database);
    await insertEventType(db);
    await insertEventType(db, { id: FEUD, name: 'Public feud' });
    await insertPlayer(db);
    await insertPlayer(db, { source: 'p02' });
    ({ id: pressSourceId } = await insertPressSource(db));
    const request = await insertRequest(db, { playerId });
    ({ id: originImportId } = await insertImport(db, { request }));
  }, DATABASE_TEST_TIMEOUT_MS);

  /** A historical event of the player, of `eventTypeId`, dated `on`, with the default source link. */
  async function historical(on: string, eventTypeId = MEDIA_STORM, player = playerId) {
    const event = await insertHistoricalEvent(db, {
      playerId: player,
      originImportId,
      overrides: { eventTypeId, sheetEventTypeId: eventTypeId, referenceDateOn: on },
    });
    await insertEventSource(db, { playerEventId: event.id });
    return event.id;
  }

  const check = async (
    links: readonly string[],
    { eventTypeId = MEDIA_STORM, windowDays = WINDOW_DAYS } = {},
  ) =>
    db.transaction(async (tx) =>
      historicalCheck(tx, { playerId, eventTypeId, at: AT, links }, windowDays),
    );

  it('[DET-58] [CA-DET-34] finds a historical event of the type dated the day before as the same fact', async () => {
    const yesterday = await historical('2026-11-19');
    expect(await check(['https://news.example.test/today'])).toStrictEqual({
      sameFactAs: yesterday,
      possibleDuplicate: false,
    });
  });

  it('[DET-58] [CL-DET-10] [CL-IMP-34] reads a historical event of another type within the window as a possible duplicate', async () => {
    await historical('2026-11-18', FEUD);
    expect(await check(['https://news.example.test/today'])).toStrictEqual({
      sameFactAs: null,
      possibleDuplicate: true,
    });
    expect(await check(['https://news.example.test/today'], { windowDays: 1 })).toStrictEqual({
      sameFactAs: null,
      possibleDuplicate: false,
    });
  });

  it('[DET-58] [CL-IMP-14] meets a historical event dated long before through a link it shares once cleaned', async () => {
    const shared = await historical('2024-11-20');
    const sharing = [`${STORM_LINK}?utm_source=feed#comments`];
    expect(await check(sharing)).toStrictEqual({ sameFactAs: shared, possibleDuplicate: false });
    expect(await check(sharing, { eventTypeId: FEUD })).toStrictEqual({
      sameFactAs: null,
      possibleDuplicate: true,
    });
    expect(await check(['https://news.example.test/other'])).toStrictEqual({
      sameFactAs: null,
      possibleDuplicate: false,
    });
  });

  it('[DET-58] [CL-IMP-12] compares a historical event dated to the minute by its instant, 24 hours a day of the window', async () => {
    // 49 hours before: two days apart by their dates, but more than 48 hours by their instants.
    await insertHistoricalEvent(db, {
      playerId,
      originImportId,
      overrides: {
        referenceAt: new Date(AT - (WINDOW_DAYS * 24 + 1) * HOUR_MS),
        referenceOffsetMinutes: 0,
        referenceDatePrecision: 'exact',
        referenceDateOn: '2026-11-18',
      },
    });
    expect(await check([])).toStrictEqual({ sameFactAs: null, possibleDuplicate: false });
    const { id: within } = await insertHistoricalEvent(db, {
      playerId,
      originImportId,
      overrides: {
        referenceAt: new Date(AT - WINDOW_DAYS * 24 * HOUR_MS),
        referenceOffsetMinutes: 0,
        referenceDatePrecision: 'exact',
        referenceDateOn: '2026-11-18',
      },
    });
    expect(await check([])).toStrictEqual({ sameFactAs: within, possibleDuplicate: false });
  });

  it('[DET-58] takes the first recorded of two matches, and ignores other players and other origins', async () => {
    await historical('2026-11-20', MEDIA_STORM, otherPlayerId);
    await insertDetectedEvent(db, { playerId, overrides: { referenceAt: new Date(AT) } });
    const first = await historical('2026-11-20');
    await historical('2026-11-19');
    expect(await check([])).toStrictEqual({ sameFactAs: first, possibleDuplicate: false });
  });

  it('[CL-DET-21] [CL-DSN-06] matches a fingerprint on its day or within the window, never beyond', async () => {
    await insertWithdrawalFingerprint(db, { playerId, eventTypeId: MEDIA_STORM, reference: AT });
    const subjects = [
      { playerId, eventTypeId: MEDIA_STORM, reference: AT },
      { playerId, eventTypeId: MEDIA_STORM, reference: toEpochMs(AT + WINDOW_DAYS * DAY_MS) },
      { playerId, eventTypeId: MEDIA_STORM, reference: toEpochMs(AT + 5 * DAY_MS) },
      { playerId, eventTypeId: FEUD, reference: AT },
      { playerId: otherPlayerId, eventTypeId: MEDIA_STORM, reference: AT },
    ];
    expect(await db.transaction(async (tx) => matchesFingerprint(tx, subjects))).toStrictEqual([
      true,
      true,
      false,
      false,
      false,
    ]);
  });

  /** An article of the player with a classified part, a model's result and one fact. */
  async function stored(
    fact: Parameters<typeof insertClassificationFact>[1]['overrides'] = {},
    part: Parameters<typeof insertArticlePart>[1]['overrides'] = CLASSIFIED,
  ) {
    const { id: articleId } = await insertArticle(db, { pressSourceId });
    const { id: partId } = await insertArticlePart(db, { articleId, playerId, overrides: part });
    const { id: resultId } = await insertClassificationResult(db, { articlePartId: partId });
    const { id: factId } = await insertClassificationFact(db, {
      classificationResultId: resultId,
      overrides: fact,
    });
    return { articleId, partId, resultId, factId };
  }

  /** Which of `ids` are still stored, in ascending order. */
  const remaining = async (
    ids: Readonly<{
      articleIds: number[];
      partIds: number[];
      resultIds: number[];
      factIds: number[];
    }>,
  ) => {
    const sorted = (rows: readonly Readonly<{ id: number }>[]) =>
      rows.map(({ id }) => id).toSorted((left, right) => left - right);
    return {
      articles: sorted(
        await db
          .select({ id: articles.id })
          .from(articles)
          .where(inArray(articles.id, ids.articleIds)),
      ),
      parts: sorted(
        await db
          .select({ id: articleParts.id })
          .from(articleParts)
          .where(inArray(articleParts.id, ids.partIds)),
      ),
      results: sorted(
        await db
          .select({ id: classificationResults.id })
          .from(classificationResults)
          .where(inArray(classificationResults.id, ids.resultIds)),
      ),
      facts: sorted(
        await db
          .select({ id: classificationFacts.id })
          .from(classificationFacts)
          .where(inArray(classificationFacts.id, ids.factIds)),
      ),
    };
  };
  const statusOf = async (articleId: number) => {
    const [row] = await db
      .select({ status: articles.processingStatus })
      .from(articles)
      .where(eq(articles.id, articleId));
    return row?.status;
  };

  it('[CL-COL-16] [CL-DET-21] erases the matched result with its facts, then its part and article left with no role', async () => {
    const matched = await stored();
    // Another article whose part keeps an earlier result, and holds a pending part of another player.
    const kept = await stored();
    await insertArticlePart(db, { articleId: kept.articleId, playerId: otherPlayerId });
    const { id: newResultId } = await insertClassificationResult(db, {
      articlePartId: kept.partId,
    });
    await db.transaction(async (tx) => {
      await eraseMatchedResults(tx, matched, []);
      await eraseMatchedResults(tx, { ...kept, resultId: newResultId }, []);
    });
    expect(
      await remaining({
        articleIds: [matched.articleId, kept.articleId],
        partIds: [matched.partId, kept.partId],
        resultIds: [matched.resultId, kept.resultId, newResultId],
        factIds: [matched.factId, kept.factId],
      }),
    ).toStrictEqual({
      articles: [kept.articleId],
      parts: [kept.partId],
      results: [kept.resultId],
      facts: [kept.factId],
    });
    expect(await statusOf(kept.articleId)).toBe('awaiting_classification');
  });

  it('[CL-COL-16] erases the waiting facts of a matching group, keeping the facts with a role and the pending parts', async () => {
    const matched = await stored();
    const alone = await stored(WAITING);
    const sharing = await stored(WAITING);
    const { id: eventId } = await insertDetectedEvent(db, { playerId });
    const { id: attachedId } = await insertClassificationFact(db, {
      classificationResultId: sharing.resultId,
      overrides: { eventTypeId: FEUD, outcome: 'attached', notRelevantReason: null },
    });
    await insertArticleAttachment(db, {
      articleId: sharing.articleId,
      playerEventId: eventId,
      classificationFactId: attachedId,
    });
    const pending = await stored(WAITING, { status: 'pending' });
    await db.transaction(async (tx) => eraseMatchedResults(tx, matched, [alone, sharing, pending]));
    expect(
      await remaining({
        articleIds: [alone.articleId, sharing.articleId, pending.articleId],
        partIds: [alone.partId, sharing.partId, pending.partId],
        resultIds: [alone.resultId, sharing.resultId, pending.resultId],
        factIds: [alone.factId, sharing.factId, attachedId, pending.factId],
      }),
    ).toStrictEqual({
      articles: [sharing.articleId, pending.articleId],
      parts: [sharing.partId, pending.partId],
      results: [sharing.resultId],
      facts: [attachedId],
    });
    expect(await statusOf(sharing.articleId)).toBe('attached');
    expect(await statusOf(pending.articleId)).toBe('awaiting_classification');
  });

  it('[CL-DET-01] recomputes the status of each article, and refuses one that is gone', async () => {
    const waiting = await stored(WAITING);
    await db.transaction(async (tx) => recomputeStatuses(tx, [waiting.articleId]));
    expect(await statusOf(waiting.articleId)).toBe('not_relevant');
    await expect(
      db.transaction(async (tx) => recomputeStatuses(tx, [UNKNOWN_ARTICLE_ID])),
    ).rejects.toThrow(`Grouping left article ${String(UNKNOWN_ARTICLE_ID)} with no status`);
  });
});
