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
  historicalEvents,
  matchesFingerprint,
  recomputeStatuses,
} from './grouping-checks';

import type { Database } from '@/lib/db';
import type { EpochMs } from '@/lib/time';

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
// Friday 20 November 2026: the clock, and the would-be event's instant at 14:00 UTC.
const NOW = toEpochMs(Date.UTC(2026, 10, 20, 18, 0));
const AT = toEpochMs(Date.UTC(2026, 10, 20, 14, 0));
const MEDIA_STORM = 'media-storm';
const FEUD = 'public-feud';
const WINDOW_DAYS = 2;
const STORM_LINK = 'https://news.example.com/media-storm';
// A link that no historical source of the file shares.
const TODAY_LINK = 'https://news.example.test/today';
// The link of a source of another historical event than the default one.
const OTHER_LINK = 'https://news.example.com/older-storm';
const CLASSIFIED = { status: 'classified', queueEntryKind: null, queuedAt: null } as const;
const WAITING = { notRelevantReason: 'below_coverage_threshold' } as const;
// A fact naming an entry of the list not to propose again, which holds the model's texts alone.
const KNOWN_ENTRY = {
  kind: 'known_entry',
  eventTypeId: FEUD,
  detectionConfidence: null,
  description: null,
  novelty: null,
} as const;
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

  /** A coverage group dated at `at`, whose other articles carry `links`. */
  type Group = Readonly<{
    reference: Readonly<{ at: EpochMs }>;
    members: readonly Readonly<{ link: string }>[];
  }>;

  /** Checks the would-be event of an article at AT carrying `link`, or of its `group`. */
  const check = async (
    link: string,
    {
      eventTypeId = MEDIA_STORM,
      windowDays = WINDOW_DAYS,
      group = null,
    }: Readonly<{ eventTypeId?: string; windowDays?: number; group?: Group | null }> = {},
  ) => {
    const recorded = await db.transaction(async (tx) => historicalEvents(tx, playerId));
    const source = { playerId, at: AT, link };
    return historicalCheck(recorded, { source, eventTypeId, group }, windowDays);
  };

  it('[DET-58] [CA-DET-34] finds a historical event of the type dated the day before as the same fact', async () => {
    const yesterday = await historical('2026-11-19');
    expect(await check(TODAY_LINK)).toStrictEqual({
      sameFactAs: yesterday,
      possibleDuplicate: false,
    });
  });

  it('[DET-58] [CL-DET-10] [CL-IMP-34] reads a historical event of another type within the window as a possible duplicate', async () => {
    await historical('2026-11-18', FEUD);
    expect(await check(TODAY_LINK)).toStrictEqual({
      sameFactAs: null,
      possibleDuplicate: true,
    });
    expect(await check(TODAY_LINK, { windowDays: 1 })).toStrictEqual({
      sameFactAs: null,
      possibleDuplicate: false,
    });
  });

  it('[DET-58] [CL-IMP-14] meets a historical event dated long before through a link it shares once cleaned', async () => {
    const shared = await historical('2024-11-20');
    const sharing = `${STORM_LINK}?utm_source=feed#comments`;
    expect(await check(sharing)).toStrictEqual({ sameFactAs: shared, possibleDuplicate: false });
    expect(await check(sharing, { eventTypeId: FEUD })).toStrictEqual({
      sameFactAs: null,
      possibleDuplicate: true,
    });
    expect(await check(TODAY_LINK)).toStrictEqual({
      sameFactAs: null,
      possibleDuplicate: false,
    });
  });

  it('[DET-58] [CL-IMP-14] gives each historical event the links of its own sources alone', async () => {
    // A feud whose source carries the article's link, and a storm of long ago with another link.
    await historical('2024-11-20', FEUD);
    const { id: olderStorm } = await insertHistoricalEvent(db, {
      playerId,
      originImportId,
      overrides: { referenceDateOn: '2023-03-01' },
    });
    await insertEventSource(db, {
      playerEventId: olderStorm,
      overrides: { url: OTHER_LINK, cleanedUrl: OTHER_LINK },
    });
    expect(await check(STORM_LINK)).toStrictEqual({ sameFactAs: null, possibleDuplicate: true });
    expect(await check(OTHER_LINK)).toStrictEqual({
      sameFactAs: olderStorm,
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
    expect(await check(TODAY_LINK)).toStrictEqual({ sameFactAs: null, possibleDuplicate: false });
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
    expect(await check(TODAY_LINK)).toStrictEqual({ sameFactAs: within, possibleDuplicate: false });
  });

  it('[DET-58] takes the first recorded of two matches, and ignores other players and other origins', async () => {
    await historical('2026-11-20', MEDIA_STORM, otherPlayerId);
    await insertDetectedEvent(db, { playerId, overrides: { referenceAt: new Date(AT) } });
    const first = await historical('2026-11-20');
    await historical('2026-11-19');
    expect(await check(TODAY_LINK)).toStrictEqual({ sameFactAs: first, possibleDuplicate: false });
  });

  it('[DET-58] [CL-DET-27] compares a group at its reference article’s instant, through the link of each of its articles', async () => {
    // Four days after the article: beyond the window from it, the same day as the group's reference.
    const later = await historical('2026-11-24');
    const reachingLater = { reference: { at: toEpochMs(AT + 4 * DAY_MS) }, members: [] };
    expect(await check(TODAY_LINK)).toStrictEqual({ sameFactAs: null, possibleDuplicate: false });
    expect(await check(TODAY_LINK, { group: reachingLater })).toStrictEqual({
      sameFactAs: later,
      possibleDuplicate: false,
    });
    // A group dated at the article meets it through the link that another of its articles shares.
    const members = [{ link: TODAY_LINK }, { link: `${STORM_LINK}?utm_source=feed` }];
    expect(await check(TODAY_LINK, { group: { reference: { at: AT }, members } })).toStrictEqual({
      sameFactAs: later,
      possibleDuplicate: false,
    });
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
    // A classified part with no result, of an article that no erasure reaches.
    const { id: bystanderArticleId } = await insertArticle(db, { pressSourceId });
    const { id: bystanderPartId } = await insertArticlePart(db, {
      articleId: bystanderArticleId,
      playerId,
      overrides: CLASSIFIED,
    });
    await db.transaction(async (tx) => {
      await eraseMatchedResults(tx, matched, []);
      await eraseMatchedResults(tx, { ...kept, resultId: newResultId }, []);
    });
    expect(
      await remaining({
        articleIds: [matched.articleId, kept.articleId, bystanderArticleId],
        partIds: [matched.partId, kept.partId, bystanderPartId],
        resultIds: [matched.resultId, kept.resultId, newResultId],
        factIds: [matched.factId, kept.factId],
      }),
    ).toStrictEqual({
      articles: [kept.articleId, bystanderArticleId],
      parts: [kept.partId, bystanderPartId],
      results: [kept.resultId],
      facts: [kept.factId],
    });
    expect(await statusOf(kept.articleId)).toBe('awaiting_classification');
  });

  it('[CL-COL-16] [DET-36] erases the waiting facts of a matching group, keeping the facts with a role and the pending parts', async () => {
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
    // A result whose other fact is linked to a pending type proposal (DET-36).
    const proposed = await stored(WAITING);
    const { id: linkedId } = await insertClassificationFact(db, {
      classificationResultId: proposed.resultId,
      overrides: { ...KNOWN_ENTRY, outcome: 'linked_to_proposal', notRelevantReason: null },
    });
    const earlier = [alone, sharing, pending, proposed];
    await db.transaction(async (tx) => eraseMatchedResults(tx, matched, earlier));
    expect(
      await remaining({
        articleIds: earlier.map(({ articleId }) => articleId),
        partIds: earlier.map(({ partId }) => partId),
        resultIds: earlier.map(({ resultId }) => resultId),
        factIds: [...earlier.map(({ factId }) => factId), attachedId, linkedId],
      }),
    ).toStrictEqual({
      articles: [sharing.articleId, pending.articleId, proposed.articleId],
      parts: [sharing.partId, pending.partId, proposed.partId],
      results: [sharing.resultId, proposed.resultId],
      facts: [attachedId, linkedId],
    });
    expect(await statusOf(sharing.articleId)).toBe('attached');
    expect(await statusOf(pending.articleId)).toBe('awaiting_classification');
    expect(await statusOf(proposed.articleId)).toBe('linked_to_proposal');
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
