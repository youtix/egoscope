import { and, eq, inArray } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import {
  articleAttachments,
  articleParts,
  articles,
  backtestRequests,
  classificationFacts,
  classificationResults,
  createTestDatabase,
  eventMarks,
  events,
  recalculationJobs,
  trackedCases,
} from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertArticle,
  insertArticlePart,
  insertBoxScores,
  insertClassificationResult,
  insertDetectedEvent,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertLeagueSeason,
  insertPlayer,
  insertPressSource,
  insertRequest,
  insertWithdrawalFingerprint,
  leaguePlayerId,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { groupFacts } from './grouping';

import type { Grouped } from './grouping';
import type { ModelFact } from './grouping-create';
import type { GroupingRequest, OwnerChoice } from './grouping-plan';
import type { Database } from '@/lib/db';
import type { EpochMs } from '@/lib/time';

const HOUR_MS = 3_600_000;
// Friday 20 November 2026, 18:00 UTC; the article of Tuesday 17 November at 15:00 Paris time.
const NOW = toEpochMs(Date.UTC(2026, 10, 20, 18, 0));
const TUESDAY_14 = toEpochMs(Date.UTC(2026, 10, 17, 14, 0));
const TUESDAY_11 = toEpochMs(Date.UTC(2026, 10, 17, 11, 0));
const MEDIA_STORM = 'media-storm';
// A type of two outlets within two days (CL-DET-27).
const FEUD = 'public-feud';
const OUTLET = 'Harbor City Hoops Daily';
const DESCRIPTION = 'The guard drew wide coverage after his record night.';
const TEMPLATE =
  'Media storm, reported by Harbor City Hoops Daily on Tuesday 17 November 2026, 15:00 Paris time';
const OTHER_PLAYER = leaguePlayerId('p02');
const CLASSIFIED = { status: 'classified', queueEntryKind: null, queuedAt: null } as const;
const OWNER_RESULT = {
  origin: 'user',
  userAction: 'manual_classification',
  instructionsVersion: null,
  modelId: null,
  attemptNumber: null,
} as const;
const COLUMNS: ModelFact = {
  eventTypeId: MEDIA_STORM,
  detectionConfidence: 85,
  description: DESCRIPTION,
  novelty: 'new_fact',
  designatedEventId: null,
  timingHintOn: null,
  injuryReturn: 'no',
  gameStakes: 'unknown',
  justification: 'The article reports the coverage of the record night.',
};
const FEUD_FACT: ModelFact = { ...COLUMNS, eventTypeId: FEUD, description: 'Two players argued.' };
const NOTHING: Omit<Grouped, 'resultStored' | 'eventIds' | 'eventsCreated'> = {
  attachedEventIds: [],
  factsAttachedToExistingEvent: 0,
  factsBelowCoverageThreshold: 0,
  factsAlreadyReportedByBacktest: 0,
};
// An article whose one fact is attached to an event.
const ATTACHED = {
  status: 'attached',
  facts: [{ outcome: 'attached', notRelevantReason: null, description: null }],
} as const;

const designating = (eventId: number, fact = COLUMNS): ModelFact => ({
  ...fact,
  novelty: 'known_event',
  designatedEventId: eventId,
});

/** The one event that a grouping created. */
function onlyEvent(grouped: Grouped): number {
  const [eventId, ...others] = grouped.eventIds;
  if (eventId === undefined || others.length > 0) {
    throw new Error('The grouping did not create exactly one event.');
  }
  return eventId;
}

describe(
  'the grouping of a result into detected events',
  { timeout: DATABASE_TEST_TIMEOUT_MS },
  () => {
    /** Where a new article is published, and by whom; `owner` gives the result to the owner. */
    type Publication = Readonly<{
      outletName?: string;
      player?: string;
      zone?: string;
      owner?: boolean;
      articleId?: number;
    }>;

    /** A stored result, with its article. */
    type Stored = Readonly<{ articleId: number; resultId: number }>;

    let db: Database;
    const playerId = leaguePlayerId('p01');

    beforeEach(async () => {
      onTestFinished(installFakeClock(fixedClock(NOW)));
      const database = await createTestDatabase();
      onTestFinished(database.close);
      ({ db } = database);
      await insertEventType(db);
      await insertEventType(db, {
        id: FEUD,
        name: 'Public feud',
        coverageThresholdOutlets: 2,
        coverageThresholdDays: 2,
      });
      await insertPlayer(db);
      await insertPlayer(db, { source: 'p02' });
    }, DATABASE_TEST_TIMEOUT_MS);

    /** The article `publication.articleId`, or a new one published at `at`. */
    async function articleAt(at: EpochMs, publication: Publication): Promise<number> {
      if (publication.articleId !== undefined) {
        return publication.articleId;
      }
      const { id: pressSourceId } = await insertPressSource(db, {
        overrides: { outletTimeZone: publication.zone ?? null },
      });
      const article = await insertArticle(db, {
        pressSourceId,
        overrides: {
          outletName: publication.outletName ?? OUTLET,
          retainedPublishedAt: new Date(at),
        },
      });
      return article.id;
    }

    /** The classified part of the article for `player`, written when it has none yet. */
    async function partOf(articleId: number, player: string): Promise<number> {
      const [existing] = await db
        .select({ id: articleParts.id })
        .from(articleParts)
        .where(and(eq(articleParts.articleId, articleId), eq(articleParts.playerId, player)));
      if (existing !== undefined) {
        return existing.id;
      }
      const part = await insertArticlePart(db, {
        articleId,
        playerId: player,
        overrides: CLASSIFIED,
      });
      return part.id;
    }

    /** A new result of the player's part of an article published at `at`, or of `articleId`. */
    async function resultAt(at: EpochMs, publication: Publication = {}): Promise<Stored> {
      const articleId = await articleAt(at, publication);
      const partId = await partOf(articleId, publication.player ?? playerId);
      const result = await insertClassificationResult(db, {
        articlePartId: partId,
        overrides: publication.owner === true ? OWNER_RESULT : {},
      });
      return { articleId, resultId: result.id };
    }

    const group = async (request: GroupingRequest) =>
      db.transaction(async (tx) => groupFacts(tx, request));
    const model = async (resultId: number, facts: readonly ModelFact[]) =>
      group({ origin: 'model', resultId, facts });
    const created = async (resultId: number, facts: readonly ModelFact[]) =>
      onlyEvent(await model(resultId, facts));
    const choose = async (resultId: number, choice: OwnerChoice) =>
      group({ origin: 'user', resultId, eventTypeId: MEDIA_STORM, choice });
    const eventRow = async (id: number) => {
      const [row] = await db.select().from(events).where(eq(events.id, id));
      return row;
    };
    const factsOf = async (resultId: number) =>
      db
        .select()
        .from(classificationFacts)
        .where(eq(classificationFacts.classificationResultId, resultId));
    const statusOf = async (articleId: number) => {
      const [row] = await db
        .select({ status: articles.processingStatus })
        .from(articles)
        .where(eq(articles.id, articleId));
      return row?.status;
    };
    /** The status of each article and the facts of each result, in their order. */
    const statesOf = async (stored: readonly Stored[]) =>
      Promise.all(
        stored.map(async ({ articleId, resultId }) => ({
          status: await statusOf(articleId),
          facts: await factsOf(resultId),
        })),
      );
    const referenceOf = async (eventId: number) => {
      const rows = await db
        .select({ articleId: articleAttachments.articleId })
        .from(articleAttachments)
        .where(
          and(
            eq(articleAttachments.playerEventId, eventId),
            eq(articleAttachments.isReference, true),
          ),
        );
      return rows.map(({ articleId }) => articleId);
    };
    const marksOf = async (eventId: number) => {
      const rows = await db.select().from(eventMarks).where(eq(eventMarks.playerEventId, eventId));
      return rows.map(({ mark }) => mark);
    };

    /** A withdrawal fingerprint of the player and `eventTypeId` at the article of Tuesday 14:00. */
    const withdrawn = async (eventTypeId: string) =>
      insertWithdrawalFingerprint(db, { playerId, eventTypeId, reference: TUESDAY_14 });

    /** A historical event of the player, of `eventTypeId`, dated `on`. */
    async function historical(on: string, eventTypeId = MEDIA_STORM): Promise<number> {
      const request = await insertRequest(db, { playerId });
      const imported = await insertImport(db, { request });
      const event = await insertHistoricalEvent(db, {
        playerId,
        originImportId: imported.id,
        overrides: { eventTypeId, sheetEventTypeId: eventTypeId, referenceDateOn: on },
      });
      return event.id;
    }

    it('[DET-17] [DET-27] [DET-30] [CA-DET-10] gives each new fact one event, two followed players two events', async () => {
      const first = await resultAt(TUESDAY_14);
      const second = await resultAt(TUESDAY_14, {
        articleId: first.articleId,
        player: OTHER_PLAYER,
      });
      const forFirst = await model(first.resultId, [COLUMNS]);
      expect(forFirst).toStrictEqual({
        resultStored: true,
        eventIds: [expect.any(Number)],
        eventsCreated: 1,
        ...NOTHING,
      });
      const forSecond = await created(second.resultId, [COLUMNS]);
      const rows = await db
        .select()
        .from(events)
        .where(inArray(events.id, [onlyEvent(forFirst), forSecond]));
      expect(new Set(rows.map((row) => row.playerId))).toStrictEqual(
        new Set([playerId, OTHER_PLAYER]),
      );
      expect(rows[0]).toMatchObject({
        origin: 'detected',
        eventTypeId: MEDIA_STORM,
        sheetVersionNumber: 1,
        referenceAt: new Date(TUESDAY_14),
        referenceDatePrecision: 'exact',
        referenceDateRule: 'earliest_source',
        description: DESCRIPTION,
        injuryReturn: 'no',
        detectionConfidence: 85,
        classificationOrigin: 'model',
      });
      expect(await statesOf([first, second])).toMatchObject([ATTACHED, ATTACHED]);
    });

    it('[DET-28] [DET-30] [DET-31] [CA-DET-15] moves the reference to an article of 11:00 attached after one of 14:00, never later', async () => {
      const at14 = await resultAt(TUESDAY_14);
      const eventId = await created(at14.resultId, [COLUMNS]);
      const at11 = await resultAt(TUESDAY_11);
      expect(await model(at11.resultId, [designating(eventId)])).toStrictEqual({
        resultStored: true,
        eventIds: [],
        eventsCreated: 0,
        ...NOTHING,
        attachedEventIds: [eventId],
        factsAttachedToExistingEvent: 1,
      });
      const at16 = await resultAt(toEpochMs(TUESDAY_14 + 2 * HOUR_MS));
      await model(at16.resultId, [designating(eventId)]);
      expect(await eventRow(eventId)).toMatchObject({ referenceAt: new Date(TUESDAY_11) });
      expect(await referenceOf(eventId)).toStrictEqual([at11.articleId]);
      expect(await statesOf([at11, at16])).toMatchObject([ATTACHED, ATTACHED]);
      // One recalculation, for the move to 11:00 alone (coordinator decision C-49).
      const jobs = await db
        .select({ cause: recalculationJobs.cause, playerIds: recalculationJobs.playerIds })
        .from(recalculationJobs);
      expect(jobs).toStrictEqual([{ cause: 'event_corrected_or_removed', playerIds: [playerId] }]);
    });

    it('[CL-DET-03] supersedes into the event a fact of an article that already sources it', async () => {
      const first = await resultAt(TUESDAY_14);
      const eventId = await created(first.resultId, [COLUMNS]);
      const again = await resultAt(TUESDAY_14, { articleId: first.articleId });
      expect(await model(again.resultId, [designating(eventId)])).toStrictEqual({
        resultStored: true,
        eventIds: [],
        eventsCreated: 0,
        ...NOTHING,
      });
      expect(await factsOf(again.resultId)).toMatchObject([
        { outcome: 'superseded', supersededIntoEventId: eventId, description: null },
      ]);
      const attachments = await db
        .select()
        .from(articleAttachments)
        .where(eq(articleAttachments.playerEventId, eventId));
      expect(attachments).toHaveLength(1);
    });

    it('[DET-28] [DET-44] [CA-DET-25] attaches a new article to a dismissed event, which stays dismissed', async () => {
      const dismissed = await insertDetectedEvent(db, {
        playerId,
        overrides: {
          referenceAt: new Date(TUESDAY_11),
          detectedStatus: 'dismissed',
          dismissedAt: new Date(NOW),
          dismissalReason: 'not_an_event',
        },
      });
      const later = await resultAt(TUESDAY_14);
      const grouped = await model(later.resultId, [designating(dismissed.id)]);
      expect(grouped).toMatchObject({ eventsCreated: 0, factsAttachedToExistingEvent: 1 });
      expect(await eventRow(dismissed.id)).toMatchObject({
        detectedStatus: 'dismissed',
        detectionConfidence: 85,
      });
      expect(await db.select({ id: events.id }).from(events)).toStrictEqual([{ id: dismissed.id }]);
      expect(await statesOf([later])).toMatchObject([ATTACHED]);
    });

    it('[DET-58] [CA-DET-34] [SUI-07] reports a fact that a backtest recorded the day before, creating no event, case or request', async () => {
      const recorded = await historical('2026-11-16');
      const requestsBefore = await db.select().from(backtestRequests);
      const today = await resultAt(TUESDAY_14);
      expect(await model(today.resultId, [COLUMNS])).toStrictEqual({
        resultStored: true,
        eventIds: [],
        eventsCreated: 0,
        ...NOTHING,
        factsAlreadyReportedByBacktest: 1,
      });
      expect(await statesOf([today])).toMatchObject([
        {
          status: 'not_relevant',
          facts: [
            {
              outcome: 'not_relevant',
              notRelevantReason: 'already_reported_by_backtest',
              matchedHistoricalEventId: recorded,
              description: DESCRIPTION,
            },
          ],
        },
      ]);
      expect({
        events: await db.select({ id: events.id }).from(events),
        cases: await db.select().from(trackedCases),
        requests: await db.select().from(backtestRequests),
      }).toStrictEqual({ events: [{ id: recorded }], cases: [], requests: requestsBefore });
    });

    it('[DET-58] [CL-DET-10] marks an event close to a historical event of another type as a possible duplicate', async () => {
      await historical('2026-11-16', FEUD);
      const today = await resultAt(TUESDAY_14);
      const eventId = await created(today.resultId, [COLUMNS]);
      expect(await marksOf(eventId)).toStrictEqual(['possible_historical_duplicate']);
    });

    it('[CL-DET-21] [CL-COL-16] stores nothing of a result that matches a withdrawal fingerprint, checked before the backtest’s events', async () => {
      await withdrawn(MEDIA_STORM);
      // The backtest recorded the same fact the day before: the fingerprint is checked first.
      const recorded = await historical('2026-11-16');
      const matched = await resultAt(TUESDAY_14);
      expect(await model(matched.resultId, [FEUD_FACT, COLUMNS])).toStrictEqual({
        resultStored: false,
        eventIds: [],
        eventsCreated: 0,
        ...NOTHING,
      });
      expect({
        results: await db.select().from(classificationResults),
        facts: await db.select().from(classificationFacts),
        parts: await db.select().from(articleParts),
        articles: await db.select().from(articles),
      }).toStrictEqual({ results: [], facts: [], parts: [], articles: [] });
      expect(await db.select({ id: events.id }).from(events)).toStrictEqual([{ id: recorded }]);
    });

    it('[CL-DET-07] [DET-58] creates the owner’s event though a fingerprint and a historical event match, his choice made', async () => {
      await withdrawn(MEDIA_STORM);
      await historical('2026-11-16');
      const owners = await resultAt(TUESDAY_14, { owner: true });
      const grouped = await choose(owners.resultId, { kind: 'new_event' });
      expect(grouped).toMatchObject({ resultStored: true, eventsCreated: 1 });
      const eventId = onlyEvent(grouped);
      expect(await eventRow(eventId)).toMatchObject({
        classificationOrigin: 'user',
        detectionConfidence: null,
        description: TEMPLATE,
      });
      expect(await marksOf(eventId)).toStrictEqual([]);
    });

    it('[DET-13] [DET-28] [DET-58] attaches the owner’s fact to the event he chose, or reports the one he matched', async () => {
      const event = await insertDetectedEvent(db, {
        playerId,
        overrides: { referenceAt: new Date(TUESDAY_11) },
      });
      const recorded = await historical('2026-11-16');
      const attached = await resultAt(TUESDAY_14, { owner: true });
      const reported = await resultAt(TUESDAY_14, { owner: true });
      expect(await choose(attached.resultId, { kind: 'attach', eventId: event.id })).toMatchObject({
        factsAttachedToExistingEvent: 1,
      });
      expect(
        await choose(reported.resultId, { kind: 'already_reported', historicalEventId: recorded }),
      ).toMatchObject({ factsAlreadyReportedByBacktest: 1 });
      // The event now holds the owner's fact alone: no confidence, and his origin (CL-DET-07).
      expect(await eventRow(event.id)).toMatchObject({
        detectionConfidence: null,
        classificationOrigin: 'user',
      });
      expect(await factsOf(reported.resultId)).toMatchObject([
        { matchedHistoricalEventId: recorded, notRelevantReason: 'already_reported_by_backtest' },
      ]);
    });

    it('[CL-DET-27] waits for the coverage threshold, then dates the group’s event at the article that meets it', async () => {
      const first = await resultAt(TUESDAY_11, { outletName: 'Outlet A' });
      expect(await model(first.resultId, [FEUD_FACT])).toStrictEqual({
        resultStored: true,
        eventIds: [],
        eventsCreated: 0,
        ...NOTHING,
        factsBelowCoverageThreshold: 1,
      });
      expect(await statusOf(first.articleId)).toBe('not_relevant');
      const sameOutlet = await resultAt(TUESDAY_14, { outletName: 'Outlet A' });
      await model(sameOutlet.resultId, [FEUD_FACT]);
      const meetingAt = toEpochMs(TUESDAY_14 + 20 * HOUR_MS);
      const meeting = await resultAt(meetingAt, { outletName: 'Outlet B' });
      const grouped = await model(meeting.resultId, [FEUD_FACT]);
      expect(grouped).toMatchObject({ eventsCreated: 1, factsBelowCoverageThreshold: 0 });
      const eventId = onlyEvent(grouped);
      expect(await eventRow(eventId)).toMatchObject({
        referenceAt: new Date(meetingAt),
        referenceDateRule: 'coverage_threshold',
        description: 'Two players argued.',
      });
      expect({
        reference: await referenceOf(eventId),
        states: await statesOf([first, sameOutlet, meeting]),
      }).toMatchObject({ reference: [meeting.articleId], states: [ATTACHED, ATTACHED, ATTACHED] });
    });

    it('[CL-DET-27] [DET-21] keeps a waiting fact’s description, which describes its group when its article is the reference', async () => {
      const first = await resultAt(TUESDAY_14, { outletName: 'Outlet A' });
      await model(first.resultId, [FEUD_FACT]);
      const [waiting] = await factsOf(first.resultId);
      const older = await resultAt(toEpochMs(TUESDAY_14 - 5 * HOUR_MS), { outletName: 'Outlet B' });
      const eventId = await created(older.resultId, [{ ...FEUD_FACT, description: 'Older.' }]);
      const event = await eventRow(eventId);
      expect([waiting, event, await marksOf(eventId)]).toMatchObject([
        { notRelevantReason: 'below_coverage_threshold', description: FEUD_FACT.description },
        { referenceAt: new Date(TUESDAY_14), description: FEUD_FACT.description },
        [],
      ]);
    });

    it('[CL-DET-21] [CL-COL-16] erases the waiting facts of a group that matches a fingerprint as it meets its threshold', async () => {
      const first = await resultAt(TUESDAY_11, { outletName: 'Outlet A' });
      await model(first.resultId, [FEUD_FACT]);
      await withdrawn(FEUD);
      const meeting = await resultAt(TUESDAY_14, { outletName: 'Outlet B' });
      expect(await model(meeting.resultId, [FEUD_FACT])).toMatchObject({ resultStored: false });
      expect(await statusOf(first.articleId)).toBeUndefined();
      expect(await statusOf(meeting.articleId)).toBeUndefined();
    });

    it('[DET-31] [CL-DET-27] moves a coverage event to the article at which its threshold is now met, no earlier', async () => {
      const first = await resultAt(TUESDAY_11, { outletName: 'Outlet A' });
      await model(first.resultId, [FEUD_FACT]);
      const meetingAt = toEpochMs(TUESDAY_11 + 10 * HOUR_MS);
      const meeting = await resultAt(meetingAt, { outletName: 'Outlet B' });
      const eventId = await created(meeting.resultId, [FEUD_FACT]);
      // Outlet E, five hours before A, meets no threshold alone: the second outlet is A's.
      const early = await resultAt(toEpochMs(TUESDAY_11 - 5 * HOUR_MS), { outletName: 'Outlet E' });
      await model(early.resultId, [designating(eventId, FEUD_FACT)]);
      expect(await eventRow(eventId)).toMatchObject({
        referenceAt: new Date(TUESDAY_11),
        referenceDateRule: 'coverage_threshold',
      });
      expect(await referenceOf(eventId)).toStrictEqual([first.articleId]);
    });

    it('[DET-58] [CL-DET-27] reports the whole group when a backtest recorded its fact, each fact keeping its description', async () => {
      const recorded = await historical('2026-11-17', FEUD);
      const first = await resultAt(TUESDAY_11, { outletName: 'Outlet A' });
      await model(first.resultId, [FEUD_FACT]);
      const meeting = await resultAt(TUESDAY_14, { outletName: 'Outlet B' });
      expect(await model(meeting.resultId, [FEUD_FACT])).toMatchObject({
        eventsCreated: 0,
        factsAlreadyReportedByBacktest: 1,
      });
      // A waiting fact that becomes reported keeps its description, as a fact not relevant does.
      const fact = { matchedHistoricalEventId: recorded, description: FEUD_FACT.description };
      const facts = [{ ...fact, notRelevantReason: 'already_reported_by_backtest' }];
      const reported = { status: 'not_relevant', facts };
      expect(await statesOf([first, meeting])).toMatchObject([reported, reported]);
    });

    it('[DET-21] creates the event with the template when the model’s text was replaced, and marks it', async () => {
      const today = await resultAt(TUESDAY_14);
      const eventId = await created(today.resultId, [{ ...COLUMNS, description: null }]);
      expect(await eventRow(eventId)).toMatchObject({ description: TEMPLATE });
      expect(await marksOf(eventId)).toStrictEqual(['description_to_review']);
    });

    it('[DET-32] [CA-DET-16] marks the event of an article of Tuesday 15:00 Paris time that says Sunday, after a Monday game', async () => {
      await insertLeagueSeason(db, '2026-27');
      await insertBoxScores(db, { playerId, source: 'p01', season: '2026-27' });
      const tuesday = await resultAt(TUESDAY_14, { zone: 'Europe/Paris' });
      const eventId = await created(tuesday.resultId, [{ ...COLUMNS, timingHintOn: '2026-11-15' }]);
      expect(await marksOf(eventId)).toStrictEqual(['dating_to_verify']);
    });
  },
);
