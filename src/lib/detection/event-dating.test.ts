import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import {
  articleAttachments,
  createTestDatabase,
  eventMarks,
  events,
  recalculationJobs,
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
  insertPlayer,
  insertPressSource,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { datingOf } from './event-dating';

import type { Thresholds } from './grouping-reference';
import type { Database } from '@/lib/db';
import type { ReferenceDateRule } from '@/lib/events';
import type { EventSourceRow } from '@/lib/testing';
import type { EpochMs } from '@/lib/time';

const HOUR_MS = 3_600_000;
// Friday 20 November 2026, 09:00 UTC, after every article and source of the file.
const NOW = toEpochMs(Date.UTC(2026, 10, 20, 9, 0));
// Tuesday 17 November 2026 at 14:00 and 11:00 UTC: the articles of CA-DET-15.
const AT_14 = toEpochMs(Date.UTC(2026, 10, 17, 14, 0));
const AT_11 = toEpochMs(Date.UTC(2026, 10, 17, 11, 0));
const AT_10 = toEpochMs(AT_11 - HOUR_MS);
const MEDIA_STORM = 'media-storm';
const NO_THRESHOLD: Thresholds = new Map();
const TWO_IN_TWO: Thresholds = new Map([[MEDIA_STORM, { outlets: 2, days: 2 }]]);

describe('what dates a detected event', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  /** The event as a caller hands it to the computation. */
  type Dated = Readonly<{ id: number; at: EpochMs; rule: ReferenceDateRule }>;

  let db: Database;
  let playerId: string;
  let pressSourceId: number;

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(NOW)));
    const database = await createTestDatabase();
    onTestFinished(database.close);
    ({ db } = database);
    await insertEventType(db);
    ({ id: playerId } = await insertPlayer(db));
    ({ id: pressSourceId } = await insertPressSource(db));
  }, DATABASE_TEST_TIMEOUT_MS);

  /** A detected event of the player, stored at `at` under `rule`. */
  async function eventAt(at: EpochMs, rule: ReferenceDateRule = 'earliest_source'): Promise<Dated> {
    const { id } = await insertDetectedEvent(db, {
      playerId,
      overrides: { referenceAt: new Date(at), referenceDateRule: rule },
    });
    return { id, at, rule };
  }

  /** Attaches to the event an article retained at `at`, through a fact of the model, and gives the article. */
  async function attach(event: Dated, at: EpochMs, outletName = 'Harbor City Hoops Daily') {
    const { id: articleId } = await insertArticle(db, {
      pressSourceId,
      overrides: { outletName, retainedPublishedAt: new Date(at) },
    });
    const part = await insertArticlePart(db, {
      articleId,
      playerId,
      overrides: { status: 'classified', queueEntryKind: null, queuedAt: null },
    });
    const result = await insertClassificationResult(db, { articlePartId: part.id });
    const fact = await insertClassificationFact(db, {
      classificationResultId: result.id,
      overrides: {
        outcome: 'attached',
        notRelevantReason: null,
        description: null,
        detectionConfidence: 80,
      },
    });
    await insertArticleAttachment(db, {
      articleId,
      playerEventId: event.id,
      classificationFactId: fact.id,
      overrides: { isReference: false },
    });
    return articleId;
  }

  /** A source that the owner supplied on the event, published at `at`, exact by default. */
  const supply = async (event: Dated, at: EpochMs, columns: Partial<EventSourceRow> = {}) =>
    insertEventSource(db, {
      playerEventId: event.id,
      overrides: {
        publicationDateOn: '2026-11-17',
        publicationAt: new Date(at),
        publicationPrecision: 'exact',
        ...columns,
      },
    });

  const compute = async ({ id, at, rule }: Dated, thresholds = NO_THRESHOLD) =>
    db.transaction(async (tx) =>
      datingOf(
        tx,
        {
          playerEventId: id,
          eventTypeId: MEDIA_STORM,
          referenceDate: { at, precision: 'exact', rule },
        },
        thresholds,
      ),
    );
  const datingFor = async (event: Dated, thresholds = NO_THRESHOLD) => {
    const { dating } = await compute(event, thresholds);
    return dating;
  };
  /** Every row that the computation could have changed. */
  const rows = async () => ({
    events: await db.select().from(events),
    attachments: await db.select().from(articleAttachments),
    marks: await db.select().from(eventMarks),
    recalculations: await db.select().from(recalculationJobs),
  });

  it('[DET-47] [DET-48] dates an event by its owner’s earlier source, with its precision and no article, and writes nothing', async () => {
    const event = await eventAt(AT_14);
    await attach(event, AT_14);
    await supply(event, AT_11, { publicationPrecision: 'approximate' });
    const before = await rows();
    expect(await compute(event)).toStrictEqual({
      dating: { at: AT_11, precision: 'approximate', articleId: null },
      detectionConfidence: 80,
      classificationOrigin: 'model',
    });
    expect(await rows()).toStrictEqual(before);
  });

  it('[DET-30] [DET-48] dates by the article at the very instant of a source, by the source one millisecond earlier', async () => {
    const event = await eventAt(AT_14);
    const articleId = await attach(event, AT_11);
    await supply(event, AT_11);
    expect(await datingFor(event)).toStrictEqual({ at: AT_11, precision: 'exact', articleId });
    const justBefore = toEpochMs(AT_11 - 1);
    await supply(event, justBefore);
    expect(await datingFor(event)).toStrictEqual({
      at: justBefore,
      precision: 'exact',
      articleId: null,
    });
  });

  it('[DET-48] takes the earliest of the owner’s sources, the first written at one instant', async () => {
    const event = await eventAt(AT_14);
    await supply(event, AT_14, { publicationPrecision: 'approximate' });
    await supply(event, AT_11);
    await supply(event, AT_11, { publicationPrecision: 'approximate' });
    expect(await datingFor(event)).toStrictEqual({
      at: AT_11,
      precision: 'exact',
      articleId: null,
    });
  });

  it('[DET-48] [CL-DET-26] reads no source without a precision, which the owner did not supply', async () => {
    const event = await eventAt(AT_14);
    await supply(event, AT_10, { publicationPrecision: null, publicationOffsetMinutes: 0 });
    expect(await datingFor(event)).toBeNull();
    await supply(event, AT_11);
    expect(await datingFor(event)).toMatchObject({ at: AT_11 });
  });

  it('[DET-48] [CL-DET-27] dates an event of a coverage threshold where its articles meet it, or by an earlier source', async () => {
    const event = await eventAt(AT_14, 'coverage_threshold');
    await attach(event, toEpochMs(AT_14 - HOUR_MS), 'Outlet A');
    const meeting = await attach(event, AT_14, 'Outlet B');
    expect(await datingFor(event, TWO_IN_TWO)).toStrictEqual({
      at: AT_14,
      precision: 'exact',
      articleId: meeting,
    });
    await supply(event, AT_11);
    expect(await datingFor(event, TWO_IN_TWO)).toStrictEqual({
      at: AT_11,
      precision: 'exact',
      articleId: null,
    });
  });

  it('[DET-47] [CL-DET-07] gives no date, no confidence and the owner’s origin to an event left with nothing', async () => {
    const event = await eventAt(AT_14);
    const other = await eventAt(AT_14);
    await attach(other, AT_11);
    await supply(other, AT_10);
    // What another event holds dates nothing here.
    expect(await compute(event)).toStrictEqual({
      dating: null,
      detectionConfidence: null,
      classificationOrigin: 'user',
    });
  });

  it('[DET-30] [DET-47] is not changed by a source or an article of another event', async () => {
    const event = await eventAt(AT_14);
    const articleId = await attach(event, AT_14);
    const other = await eventAt(AT_14);
    await attach(other, AT_11);
    await supply(other, AT_10);
    expect(await datingFor(event)).toStrictEqual({ at: AT_14, precision: 'exact', articleId });
  });

  it('[DET-31] [DET-47] gives a date later than the stored one, for its caller to judge', async () => {
    const event = await eventAt(AT_11);
    const articleId = await attach(event, AT_14);
    expect(await datingFor(event)).toStrictEqual({ at: AT_14, precision: 'exact', articleId });
  });
});
