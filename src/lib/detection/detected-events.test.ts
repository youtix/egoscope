import { eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import { sheetOfEvent } from '@/lib/alerts';
import {
  articleAttachments,
  articles,
  backtestRequestEvents,
  backtestRequests,
  classificationFacts,
  classificationResults,
  createTestDatabase,
  eventMarks,
  events,
} from '@/lib/db';
import { setParam } from '@/lib/params';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertAlertSheet,
  insertArticle,
  insertArticleAttachment,
  insertArticlePart,
  insertAwaitingCase,
  insertBoxScores,
  insertClassificationFact,
  insertClassificationResult,
  insertDetectedEvent,
  insertEventMark,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertLeagueSeason,
  insertPlayer,
  insertPressSource,
  insertRequest,
  insertSheetEvent,
  insertSheetSection,
  leaguePlayerId,
  MEDIA_STORM,
  readInStorageOrder,
  teamOneGameOn,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { detectedEventDetail, detectedEvents } from './detected-events';

import type { NewClassificationFactRow, NewClassificationResultRow } from './types';
import type { Database } from '@/lib/db';
import type { NewEventRow } from '@/lib/events';
import type { EpochMs } from '@/lib/time';

// Sunday 8 November 2026, noon in New York: team 1 of the invented league plays next on the
// 10th, then on the 13th (the league's README). The article of the event is published that
// morning, before both games.
const NOW = toEpochMs(Date.UTC(2026, 10, 8, 17, 0));
const REFERENCE = toEpochMs(Date.UTC(2026, 10, 8, 12, 0));
const CREATED = toEpochMs(Date.UTC(2026, 10, 8, 13, 0));
const HOUR = 3_600_000;
const P01 = leaguePlayerId('p01');
// A player of the league with no stored game: no expected game is known for him.
const P02 = leaguePlayerId('p02');
const FEUD = 'locker-room-feud';
// An event of the second type, whose case may stand on a game a media storm's case holds.
const OF_FEUD = { eventTypeId: FEUD, sheetEventTypeId: FEUD } as const;
const MODEL = 'workersAi/@cf/zai-org/glm-4.7-flash';
const OUTLET = 'Hoop Ledger';
const DISMISSED = { detectedStatus: 'dismissed', dismissalReason: 'not_an_event' } as const;
// A part that the model answered, out of the queue.
const CLASSIFIED = { status: 'classified', queueEntryKind: null, queuedAt: null } as const;
const ATTACHED = { outcome: 'attached', notRelevantReason: null, detectionConfidence: 85 } as const;

const at = (instant: number): Date => new Date(instant);
const later = (instant: number, hours: number): EpochMs => toEpochMs(instant + hours * HOUR);
const idsOf = (lines: readonly Readonly<{ id: number }>[]): readonly number[] =>
  lines.map(({ id }) => id);

describe('the reads of the detected events', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let pressSourceId: number;
  let expected: Awaited<ReturnType<typeof teamOneGameOn>>;
  let measured: Awaited<ReturnType<typeof teamOneGameOn>>;

  type AttachOptions = Readonly<{
    publishedAt: EpochMs;
    isReference?: boolean;
    result?: Partial<NewClassificationResultRow>;
    fact?: Partial<NewClassificationFactRow>;
  }>;

  /** A detected event of the player, its article of the morning, created at 13:00. */
  const detected = async (overrides: Partial<NewEventRow> = {}, playerId = P01) => {
    const row = await insertDetectedEvent(db, {
      playerId,
      overrides: { referenceAt: at(REFERENCE), createdAt: at(CREATED), ...overrides },
    });
    return row.id;
  };

  /**
   * The event's case, measured on the game `gameId`, or awaiting its game without one; a
   * player has one case of a type per game, so a second case of the game takes another type.
   */
  const inCase = async (eventId: number, gameId?: number, eventTypeId = MEDIA_STORM) => {
    const measuredGame =
      gameId === undefined
        ? {}
        : { measuredGameId: gameId, statusReason: 'baseline_building' as const };
    const row = await insertAwaitingCase(db, {
      playerId: P01,
      overrides: { eventTypeId, ...measuredGame },
    });
    await db.update(events).set({ caseId: row.id }).where(eq(events.id, eventId));
  };

  /** Attaches a new article of the player's, published at `publishedAt`, to the event. */
  const attach = async (eventId: number, options: AttachOptions) => {
    const article = await insertArticle(db, {
      pressSourceId,
      overrides: {
        outletName: OUTLET,
        retainedPublishedAt: at(options.publishedAt),
        firstCollectedAt: at(options.publishedAt),
        processingStatus: 'attached',
      },
    });
    const part = await insertArticlePart(db, {
      articleId: article.id,
      playerId: P01,
      overrides: CLASSIFIED,
    });
    const result = await insertClassificationResult(db, {
      articlePartId: part.id,
      overrides: { modelId: MODEL, classifiedAt: at(CREATED), ...options.result },
    });
    const fact = await insertClassificationFact(db, {
      classificationResultId: result.id,
      overrides: { ...ATTACHED, ...options.fact },
    });
    const attachment = await insertArticleAttachment(db, {
      articleId: article.id,
      playerEventId: eventId,
      classificationFactId: fact.id,
      overrides: { isReference: options.isReference ?? false, attachedAt: at(CREATED) },
    });
    return { article, result, fact, attachment };
  };

  const marksOf = async (eventId: number) => {
    const detail = await detectedEventDetail(db, eventId);
    return detail?.marks;
  };
  const dismissalOf = async (eventId: number) => {
    const detail = await detectedEventDetail(db, eventId);
    return detail?.dismissal;
  };
  /** The identifiers that the filter lists, in increasing order. */
  const listed = async (filter: Parameters<typeof detectedEvents>[1]) => {
    const page = await detectedEvents(db, filter);
    return idsOf(page.items).toSorted((left, right) => left - right);
  };

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(NOW)));
    const database = await createTestDatabase();
    onTestFinished(database.close);
    ({ db } = database);
    await insertEventType(db);
    await insertEventType(db, { id: FEUD, name: 'Locker-room feud' });
    await insertLeagueSeason(db, '2026-27');
    await insertPlayer(db);
    await insertPlayer(db, { source: 'p02' });
    await insertBoxScores(db, { playerId: P01, source: 'p01', season: '2026-27' });
    ({ id: pressSourceId } = await insertPressSource(db));
    expected = await teamOneGameOn(db, '2026-11-10');
    measured = await teamOneGameOn(db, '2026-11-13');
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[DET-33] [CA-DET-17] marks an event published before its game but created after the tip-off, its reference date still the publication', async () => {
    const late = await detected({ createdAt: at(later(expected.scheduledStartAt, 1)) });
    await attach(late, { publishedAt: REFERENCE, isReference: true });

    const read = await detectedEventDetail(db, late);

    expect(read).toMatchObject({
      referenceAt: REFERENCE,
      mainSource: { outletName: OUTLET, publishedAt: REFERENCE },
      marks: ['detected_after_tip_off'],
    });
    await expect(marksOf(await detected())).resolves.toStrictEqual([]);
  });

  it('[DET-33] [CL-DET-16] sets the mark when the expected game starts at or before the creation instant, and not a millisecond after', async () => {
    const atStart = await detected({ createdAt: at(expected.scheduledStartAt) });
    const justBefore = await detected({ createdAt: at(expected.scheduledStartAt - 1) });

    await expect(marksOf(atStart)).resolves.toStrictEqual(['detected_after_tip_off']);
    await expect(marksOf(justBefore)).resolves.toStrictEqual([]);
  });

  it('[DET-33] [CL-DET-16] takes the expected game after the reference instant, not after the creation', async () => {
    // Referenced after the game of the 10th: his expected game is the one of the 13th.
    const event = await detected({
      referenceAt: at(later(expected.scheduledStartAt, 1)),
      createdAt: at(later(expected.scheduledStartAt, 2)),
    });

    await expect(marksOf(event)).resolves.toStrictEqual([]);
  });

  it('[DET-33] [CL-DET-16] confirms or lifts the mark against the measured game once it is known', async () => {
    const afterExpected = at(later(expected.scheduledStartAt, 1));
    const lifted = await detected({ createdAt: afterExpected });
    await inCase(lifted, measured.gameId);
    const confirmed = await detected({ ...OF_FEUD, createdAt: at(measured.scheduledStartAt) });
    await inCase(confirmed, measured.gameId, FEUD);
    const awaiting = await detected({ createdAt: afterExpected });
    await inCase(awaiting);

    await expect(marksOf(lifted)).resolves.toStrictEqual([]);
    await expect(marksOf(confirmed)).resolves.toStrictEqual(['detected_after_tip_off']);
    await expect(marksOf(awaiting)).resolves.toStrictEqual(['detected_after_tip_off']);
  });

  it('[DET-33] [CL-DET-16] leaves the mark out with neither a measured nor an expected game', async () => {
    const event = await detected({ createdAt: at(later(measured.scheduledStartAt, 48)) }, P02);

    await expect(marksOf(event)).resolves.toStrictEqual([]);
  });

  it('[CL-DET-15] [DET-46] places a dismissal against the expected game, at its start after tip-off', async () => {
    const after = await detected({ ...DISMISSED, dismissedAt: at(expected.scheduledStartAt) });
    const before = await detected({
      ...DISMISSED,
      dismissedAt: at(expected.scheduledStartAt - 1),
    });

    await expect(dismissalOf(after)).resolves.toStrictEqual({
      reason: 'not_an_event',
      at: expected.scheduledStartAt,
      isPostTipOff: true,
    });
    await expect(dismissalOf(before)).resolves.toMatchObject({ isPostTipOff: false });
  });

  it('[CL-DET-15] places a dismissal against the measured game once known, and before tip-off with neither game', async () => {
    const afterExpected = at(later(expected.scheduledStartAt, 1));
    const measuredLater = await detected({ ...DISMISSED, dismissedAt: afterExpected });
    await inCase(measuredLater, measured.gameId);
    const afterMeasured = await detected({
      ...OF_FEUD,
      ...DISMISSED,
      dismissedAt: at(measured.scheduledStartAt),
    });
    await inCase(afterMeasured, measured.gameId, FEUD);
    const withoutGame = await detected(
      { ...DISMISSED, dismissedAt: at(later(measured.scheduledStartAt, 48)) },
      P02,
    );

    await expect(dismissalOf(measuredLater)).resolves.toMatchObject({ isPostTipOff: false });
    await expect(dismissalOf(afterMeasured)).resolves.toMatchObject({ isPostTipOff: true });
    await expect(dismissalOf(withoutGame)).resolves.toMatchObject({ isPostTipOff: false });
  });

  it('[IHM-32] reads no dismissal for a detected event that keeps a former dismissal instant', async () => {
    const reinstated = await detected({ dismissedAt: at(CREATED) });

    await expect(detectedEventDetail(db, reinstated)).resolves.toMatchObject({
      status: 'detected',
      dismissal: null,
    });
  });

  it('[IHM-32] [CL-IHM-18] reads the sheet and the requests each event triggered and its case status', async () => {
    const event = await detected({ detectionConfidence: 85, rowVersion: 3 });
    await attach(event, { publishedAt: REFERENCE, isReference: true });
    await inCase(event);
    await insertEventMark(db, { playerEventId: event });
    const sheet = await insertAlertSheet(db, { playerId: P01 });
    const section = await insertSheetSection(db, { alertSheetId: sheet.id });
    await insertSheetEvent(db, { sectionId: section.id, playerEventId: event });
    const first = await insertRequest(db, { playerId: P01 });
    // A player has one request to do at a time: the second is another player's.
    const second = await insertRequest(db, { playerId: P02 });
    const other = await detected();
    await db.insert(backtestRequestEvents).values([
      { backtestRequestId: second.id, playerEventId: event },
      { backtestRequestId: first.id, playerEventId: event },
      { backtestRequestId: first.id, playerEventId: other },
    ]);
    // Written again, the first request is stored last.
    await db
      .update(backtestRequests)
      .set({ reference: first.reference })
      .where(eq(backtestRequests.id, first.id));

    const page = await readInStorageOrder(db, async (tx) => detectedEvents(tx));

    const placed = await sheetOfEvent(db, event);
    expect(placed?.number).toBe(sheet.id);
    expect(page.items.find(({ id }) => id === event)).toStrictEqual({
      id: event,
      playerId: P01,
      playerName: 'Ansel Varga',
      eventTypeId: MEDIA_STORM,
      typeName: 'Media storm',
      referenceAt: REFERENCE,
      referenceDatePrecision: 'exact',
      createdAt: CREATED,
      mainSource: { outletName: OUTLET, publishedAt: REFERENCE },
      detectionConfidence: 85,
      classificationOrigin: 'model',
      status: 'detected',
      dismissal: null,
      marks: ['dating_to_verify'],
      sheet: placed,
      requests: [
        { id: first.id, reference: first.reference },
        { id: second.id, reference: second.reference },
      ],
      caseStatus: 'awaiting_game',
      rowVersion: 3,
    });
    expect(page.items.find(({ id }) => id === other)).toMatchObject({
      mainSource: null,
      marks: [],
      sheet: null,
      requests: [{ id: first.id, reference: first.reference }],
      caseStatus: null,
    });
  });

  it('[DET-32] [CL-DET-10] reads the stored marks still set, in the order they were set', async () => {
    const event = await detected();
    const duplicate = await insertEventMark(db, {
      playerEventId: event,
      overrides: { mark: 'possible_historical_duplicate' },
    });
    await insertEventMark(db, { playerEventId: event });
    await insertEventMark(db, {
      playerEventId: event,
      overrides: { mark: 'description_to_review', status: 'lifted', resolvedAt: at(NOW) },
    });
    // Written again, the first mark is stored last.
    await db
      .update(eventMarks)
      .set({ setAt: at(NOW) })
      .where(eq(eventMarks.id, duplicate.id));

    const page = await readInStorageOrder(db, async (tx) => detectedEvents(tx));

    expect(page.items.map(({ marks }) => marks)).toStrictEqual([
      ['possible_historical_duplicate', 'dating_to_verify'],
    ]);
  });

  it('[IHM-32] reads the reference article as the main source, once for each event', async () => {
    const event = await detected();
    await attach(event, { publishedAt: later(REFERENCE, -1) });
    await attach(event, { publishedAt: REFERENCE, isReference: true });
    await attach(event, { publishedAt: later(REFERENCE, 1) });

    const page = await detectedEvents(db);

    expect(page.items.map(({ id, mainSource }) => ({ id, mainSource }))).toStrictEqual([
      { id: event, mainSource: { outletName: OUTLET, publishedAt: REFERENCE } },
    ]);
  });

  it('[IHM-32] reads an event of the owner with its user origin and no confidence (CL-DET-07)', async () => {
    const owners = await detected({ detectionConfidence: null, classificationOrigin: 'user' });

    await expect(detectedEventDetail(db, owners)).resolves.toMatchObject({
      detectionConfidence: null,
      classificationOrigin: 'user',
    });
  });

  it('[IHM-32] lists the detected events newest created first, the later written first at the same instant', async () => {
    const oldest = await detected({ createdAt: at(later(CREATED, -2)) });
    const newest = await detected({ createdAt: at(later(CREATED, 2)) });
    const tiedFirst = await detected();
    const tiedSecond = await detected();
    await db
      .update(events)
      .set({ updatedAt: at(NOW) })
      .where(eq(events.id, newest));

    const page = await readInStorageOrder(db, async (tx) => detectedEvents(tx));

    expect(idsOf(page.items)).toStrictEqual([newest, tiedSecond, tiedFirst, oldest]);
  });

  it('[IHM-32] filters by status, player and type, and lists no historical event', async () => {
    const kept = await detected();
    const dismissed = await detected({ ...DISMISSED, dismissedAt: at(CREATED) });
    const ofP02 = await detected({}, P02);
    const feud = await detected(OF_FEUD);
    const request = await insertRequest(db, { playerId: P01 });
    const imported = await insertImport(db, { request });
    await insertHistoricalEvent(db, { playerId: P01, originImportId: imported.id });
    const reads = {
      all: await listed({}),
      dismissed: await listed({ status: 'dismissed' }),
      detected: await listed({ status: 'detected' }),
      ofP02: await listed({ playerId: P02 }),
      feud: await listed({ eventTypeId: FEUD }),
      combined: await listed({ playerId: P01, eventTypeId: MEDIA_STORM, status: 'detected' }),
    };

    expect(reads).toStrictEqual({
      all: [kept, dismissed, ofP02, feud],
      dismissed: [dismissed],
      detected: [kept, ofP02, feud],
      ofP02: [ofP02],
      feud: [feud],
      combined: [kept],
    });
  });

  it('[DET-32] [CL-DET-10] [IHM-20] filters by a mark alone, a lifted mark no longer marking its event', async () => {
    const toVerify = await detected();
    await insertEventMark(db, { playerEventId: toVerify });
    const lifted = await detected();
    await insertEventMark(db, {
      playerEventId: lifted,
      overrides: { status: 'lifted', resolvedAt: at(NOW) },
    });
    const duplicate = await detected();
    await insertEventMark(db, {
      playerEventId: duplicate,
      overrides: { mark: 'possible_historical_duplicate' },
    });
    await expect(listed({ mark: 'dating_to_verify' })).resolves.toStrictEqual([toVerify]);
    await expect(listed({ mark: 'possible_historical_duplicate' })).resolves.toStrictEqual([
      duplicate,
    ]);
  });

  it('[IHM-18] pages the detected events by display.listPageSize', async () => {
    await db.transaction(async (tx) =>
      setParam(tx, { key: 'display.listPageSize', value: 10, expectedVersion: 0 }),
    );
    const ids: number[] = [];
    for (let hour = 0; hour < 11; hour += 1) {
      const createdAt = at(later(CREATED, hour));
      ids.push(await detected({ createdAt }));
    }

    const first = await detectedEvents(db);
    const second = await detectedEvents(db, { page: 2 });

    const newestTen = ids.toReversed().slice(0, 10);
    expect(idsOf(first.items)).toStrictEqual(newestTen);
    expect(first).toMatchObject({ page: 1, hasNextPage: true });
    expect(idsOf(second.items)).toStrictEqual([ids[0]]);
    expect(second).toMatchObject({ page: 2, hasNextPage: false });
  });

  it('[DET-53] [DET-54] [CA-DET-31] gives the three attached articles, the reference one, and the result that attached each', async () => {
    const event = await detected();
    const second = await attach(event, { publishedAt: later(REFERENCE, 2) });
    const reference = await attach(event, {
      publishedAt: REFERENCE,
      isReference: true,
      result: { playerCorrectedAt: at(NOW), attemptNumber: 2 },
    });
    const third = await attach(event, {
      publishedAt: later(REFERENCE, 2),
      result: {
        origin: 'user',
        userAction: 'manual_classification',
        instructionsVersion: null,
        modelId: null,
        attemptNumber: null,
        classifiedAt: at(NOW),
      },
      fact: { detectionConfidence: null, justification: null },
    });
    const elsewhere = await detected();
    await attach(elsewhere, { publishedAt: REFERENCE });
    // Written again, the second article, its result, its fact and its attachment are stored
    // last, whichever of their tables a join reads first.
    await db
      .update(articles)
      .set({ title: second.article.title })
      .where(eq(articles.id, second.article.id));
    await db
      .update(classificationResults)
      .set({ classifiedAt: sql`${classificationResults.classifiedAt}` })
      .where(eq(classificationResults.id, second.result.id));
    await db
      .update(classificationFacts)
      .set({ justification: sql`${classificationFacts.justification}` })
      .where(eq(classificationFacts.id, second.fact.id));
    await db
      .update(articleAttachments)
      .set({ attachedAt: sql`${articleAttachments.attachedAt}` })
      .where(eq(articleAttachments.id, second.attachment.id));

    const detail = await readInStorageOrder(db, async (tx) => detectedEventDetail(tx, event));

    const modelResult = {
      origin: 'model',
      userAction: null,
      classifiedAt: CREATED,
      instructionsVersion: 'classification-v1',
      modelId: MODEL,
      attemptNumber: 1,
      playerCorrectedAt: null,
      eventTypeId: MEDIA_STORM,
      detectionConfidence: 85,
      justification: 'The article reports the coverage of the record night.',
    };
    expect(detail?.articles).toStrictEqual([
      {
        articleId: reference.article.id,
        title: reference.article.title,
        outletName: OUTLET,
        link: reference.article.link,
        retainedPublishedAt: REFERENCE,
        isReference: true,
        attachedAt: CREATED,
        result: { ...modelResult, attemptNumber: 2, playerCorrectedAt: NOW },
      },
      {
        articleId: second.article.id,
        title: second.article.title,
        outletName: OUTLET,
        link: second.article.link,
        retainedPublishedAt: later(REFERENCE, 2),
        isReference: false,
        attachedAt: CREATED,
        result: modelResult,
      },
      expect.objectContaining({
        articleId: third.article.id,
        result: {
          ...modelResult,
          origin: 'user',
          userAction: 'manual_classification',
          classifiedAt: NOW,
          instructionsVersion: null,
          modelId: null,
          attemptNumber: null,
          detectionConfidence: null,
          justification: null,
        },
      }),
    ]);
    expect(detail).toMatchObject({ id: event, mainSource: { publishedAt: REFERENCE } });
  });

  it('[IHM-67] reads no detail for an unknown event or one that detection did not create', async () => {
    const request = await insertRequest(db, { playerId: P01 });
    const imported = await insertImport(db, { request });
    const historical = await insertHistoricalEvent(db, {
      playerId: P01,
      originImportId: imported.id,
    });

    await expect(detectedEventDetail(db, historical.id)).resolves.toBeNull();
    await expect(detectedEventDetail(db, historical.id + 1)).resolves.toBeNull();
  });
});
