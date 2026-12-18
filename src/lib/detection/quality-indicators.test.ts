import { inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from 'vitest';

import { createTestDatabase, eventCorrections, eventTypes, games } from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertArticle,
  insertArticleAttachment,
  insertArticlePart,
  insertClassificationFact,
  insertClassificationResult,
  insertDetectedEvent,
  insertEventStatusChange,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertPlayer,
  insertPressSource,
  insertRequest,
  leaguePlayerId,
  profiledPlayer,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { qualityIndicators } from './quality-indicators';

import type { ModelIndicators } from './quality-indicators';
import type { Database } from '@/lib/db';
import type { DismissalReason } from '@/lib/events';
import type { ProfiledPlayer } from '@/lib/testing';

const P01 = leaguePlayerId('p01');
const NOW = toEpochMs(Date.UTC(2026, 10, 20, 8, 15));
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const PERIOD_START = toEpochMs(Date.UTC(2031, 2, 10));
const PERIOD = { from: PERIOD_START, to: toEpochMs(PERIOD_START + DAY_MS) };
const EVERY_TIME = { from: toEpochMs(Date.UTC(2000, 0, 1)), to: toEpochMs(Date.UTC(2050, 0, 1)) };
// The models of the tests, each as the stored identifier a provider and its model make.
const ALPHA = 'Alpha/model-small';
const BETA = 'Beta/model-large';
const GAMMA = 'Gamma/model-medium';

/** The instant `offset` milliseconds after the start of the period. */
const inPeriod = (offset: number): Date => new Date(PERIOD_START + offset);

/** The indicators that a database gives for `period`, with the names the tests read. */
function indicatorsOf(rows: readonly ModelIndicators[], modelId: string | null) {
  return rows.find((row) => row.modelId === modelId);
}

type Answer = Readonly<{
  eventId: number;
  modelId: string | null;
  classifiedAt: number;
  // A fact that a rescue superseded into the event, instead of one attached to it.
  isSuperseded?: boolean;
}>;

/**
 * Writes the answer of a model, or of the owner when `modelId` is null, to one article of
 * the player, with one fact that attached the article to the event or was superseded
 * into it.
 */
async function writeAnswer(db: Database, sourceId: number, answer: Answer): Promise<void> {
  const article = await insertArticle(db, { pressSourceId: sourceId });
  const part = await insertArticlePart(db, { articleId: article.id, playerId: P01 });
  const classifiedAt = new Date(answer.classifiedAt);
  const result = await insertClassificationResult(db, {
    articlePartId: part.id,
    overrides:
      answer.modelId === null
        ? {
            origin: 'user',
            userAction: 'manual_classification',
            instructionsVersion: null,
            modelId: null,
            attemptNumber: null,
            classifiedAt,
          }
        : { modelId: answer.modelId, classifiedAt },
  });
  const fact = await insertClassificationFact(db, {
    classificationResultId: result.id,
    overrides:
      answer.isSuperseded === true
        ? { outcome: 'superseded', notRelevantReason: null, supersededIntoEventId: answer.eventId }
        : { outcome: 'attached', notRelevantReason: null },
  });
  if (answer.isSuperseded !== true) {
    await insertArticleAttachment(db, {
      articleId: article.id,
      playerEventId: answer.eventId,
      classificationFactId: fact.id,
    });
  }
}

/** Writes detected events of the player, created at an instant and classified by a model of the tests. */
function detector(db: Database, sourceId: number) {
  type EventOverrides = NonNullable<Parameters<typeof insertDetectedEvent>[1]['overrides']>;
  return async (modelId: string, createdAt: Date, overrides: EventOverrides = {}) => {
    const event = await insertDetectedEvent(db, {
      playerId: P01,
      overrides: { createdAt, ...overrides },
    });
    await writeAnswer(db, sourceId, {
      eventId: event.id,
      modelId,
      classifiedAt: createdAt.getTime(),
    });
    return event;
  };
}

/** A row of the indicators with every count at zero. */
function emptyRow(modelId: string | null): ModelIndicators {
  return {
    modelId,
    eventsDetected: 0,
    dismissals: [],
    corrections: 0,
    rescues: 0,
    proposalsSubmitted: 0,
  };
}

/** A database of its own with the media storm and the first invented player, at a fixed instant. */
async function seededDatabase() {
  onTestFinished(installFakeClock(fixedClock(NOW)));
  const opened = await createTestDatabase();
  onTestFinished(opened.close);
  await insertEventType(opened.db);
  await insertPlayer(opened.db);
  const source = await insertPressSource(opened.db);
  return { db: opened.db, sourceId: source.id, detectedBy: detector(opened.db, source.id) };
}

describe('the quality indicators of the detection', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[DET-56] [CL-DET-24] counts the detected events by creation instant, the start of the period included and its end excluded, for each model', async () => {
    const { db, detectedBy } = await seededDatabase();
    await detectedBy(ALPHA, inPeriod(-1));
    await detectedBy(ALPHA, inPeriod(0));
    await detectedBy(ALPHA, inPeriod(HOUR_MS));
    await detectedBy(BETA, inPeriod(DAY_MS - 1));
    await detectedBy(BETA, inPeriod(DAY_MS));
    const origin = await insertImport(db, { request: await insertRequest(db, { playerId: P01 }) });
    await insertHistoricalEvent(db, {
      playerId: P01,
      originImportId: origin.id,
      overrides: { createdAt: inPeriod(HOUR_MS) },
    });

    const rows = await qualityIndicators(db, PERIOD);

    expect(rows).toStrictEqual([
      { ...emptyRow(ALPHA), eventsDetected: 2 },
      { ...emptyRow(BETA), eventsDetected: 1 },
    ]);
  });

  it('[DET-56] [CL-DET-24] orders the models by their stored value, the owner’s own classification last, and puts an event with no model answer in that row', async () => {
    const { db, sourceId, detectedBy } = await seededDatabase();
    await detectedBy(GAMMA, inPeriod(HOUR_MS));
    await detectedBy(ALPHA, inPeriod(HOUR_MS));
    await detectedBy(BETA, inPeriod(HOUR_MS));
    const owned = await insertDetectedEvent(db, {
      playerId: P01,
      overrides: { createdAt: inPeriod(HOUR_MS), classificationOrigin: 'user' },
    });
    await writeAnswer(db, sourceId, {
      eventId: owned.id,
      modelId: null,
      classifiedAt: PERIOD_START + HOUR_MS,
    });

    const rows = await qualityIndicators(db, PERIOD);

    expect(rows.map(({ modelId, eventsDetected }) => [modelId, eventsDetected])).toStrictEqual([
      [ALPHA, 1],
      [BETA, 1],
      [GAMMA, 1],
      [null, 1],
    ]);
  });

  it('[DET-56] [CL-DET-24] gives an event the model of its earliest model answer, whatever the owner answered first, or of the fact a rescue superseded into it', async () => {
    const { db, sourceId } = await seededDatabase();
    const created = inPeriod(HOUR_MS);
    const contested = await insertDetectedEvent(db, {
      playerId: P01,
      overrides: { createdAt: created },
    });
    // Written out of order, so that neither the id nor the writing order gives the answer.
    await writeAnswer(db, sourceId, {
      eventId: contested.id,
      modelId: BETA,
      classifiedAt: PERIOD_START + 3 * HOUR_MS,
    });
    await writeAnswer(db, sourceId, {
      eventId: contested.id,
      modelId: ALPHA,
      classifiedAt: PERIOD_START + 2 * HOUR_MS,
    });
    await writeAnswer(db, sourceId, {
      eventId: contested.id,
      modelId: null,
      classifiedAt: PERIOD_START + HOUR_MS,
    });
    const rescued = await insertDetectedEvent(db, {
      playerId: P01,
      overrides: { createdAt: created },
    });
    await writeAnswer(db, sourceId, {
      eventId: rescued.id,
      modelId: GAMMA,
      classifiedAt: PERIOD_START + HOUR_MS,
      isSuperseded: true,
    });

    const rows = await qualityIndicators(db, PERIOD);

    expect(rows.map(({ modelId, eventsDetected }) => [modelId, eventsDetected])).toStrictEqual([
      [ALPHA, 1],
      [GAMMA, 1],
    ]);
  });

  it('[DET-56] [CL-DET-24] [CA-DET-33] counts the events corrected and the events rescued apart, each once however many fields or corrections it has, each by its own instant', async () => {
    const { db, detectedBy } = await seededDatabase();
    const alpha = await detectedBy(ALPHA, inPeriod(-5 * DAY_MS));
    const alphaAgain = await detectedBy(ALPHA, inPeriod(-5 * DAY_MS));
    const beta = await detectedBy(BETA, inPeriod(-5 * DAY_MS));
    const origin = await insertImport(db, { request: await insertRequest(db, { playerId: P01 }) });
    const historical = await insertHistoricalEvent(db, {
      playerId: P01,
      originImportId: origin.id,
    });
    const correction = (
      playerEventId: number,
      field: 'description' | 'event_type' | 'rescued',
      at: number,
    ) => ({ playerEventId, field, correctedAt: inPeriod(at) });
    await db.insert(eventCorrections).values([
      // One correction of two fields writes a row for each, at the same instant.
      correction(alpha.id, 'description', 0),
      correction(alpha.id, 'event_type', 0),
      // A second correction of the same event, later in the period.
      correction(alpha.id, 'description', HOUR_MS),
      correction(alpha.id, 'rescued', 2 * HOUR_MS),
      correction(alphaAgain.id, 'description', HOUR_MS),
      correction(beta.id, 'rescued', DAY_MS - 1),
      correction(beta.id, 'rescued', DAY_MS),
      correction(beta.id, 'description', -1),
      correction(historical.id, 'description', HOUR_MS),
    ]);

    const rows = await qualityIndicators(db, PERIOD);

    expect(rows).toStrictEqual([
      { ...emptyRow(ALPHA), corrections: 2, rescues: 1 },
      { ...emptyRow(BETA), rescues: 1 },
    ]);
  });

  it('[DET-56] [CL-DET-24] counts the proposals that detection transmitted, by the instant of the proposal, for the model of the fact that created it', async () => {
    const { db, sourceId } = await seededDatabase();
    const proposal = async (
      id: string,
      createdAt: Date,
      origin: 'detection' | 'scoping' = 'detection',
    ) => insertEventType(db, { id, status: 'proposed', origin, createdAt, noFitReason: null });
    const factOf = async (
      kind: 'new_type' | 'known_entry',
      {
        typeId,
        modelId,
        classifiedAt,
      }: Readonly<{ typeId: string; modelId: string; classifiedAt: number }>,
    ) => {
      const article = await insertArticle(db, { pressSourceId: sourceId });
      const part = await insertArticlePart(db, { articleId: article.id, playerId: P01 });
      const result = await insertClassificationResult(db, {
        articlePartId: part.id,
        overrides: { modelId, classifiedAt: new Date(classifiedAt) },
      });
      await insertClassificationFact(db, {
        classificationResultId: result.id,
        overrides: {
          kind,
          eventTypeId: typeId,
          detectionConfidence: null,
          description: null,
          novelty: null,
          outcome: 'linked_to_proposal',
          notRelevantReason: null,
        },
      });
    };
    const linkedFact = async (typeId: string, modelId: string, classifiedAt: number) =>
      factOf('new_type', { typeId, modelId, classifiedAt });
    await proposal('first-proposal', inPeriod(HOUR_MS));
    // The fact written first was answered last: the model that proposed the type is the earliest answer.
    await linkedFact('first-proposal', ALPHA, PERIOD_START + 2 * HOUR_MS);
    await linkedFact('first-proposal', BETA, PERIOD_START + HOUR_MS);
    // A later fact that names the type, answered earlier still, does not create it: it gives no proposal to its model.
    await factOf('known_entry', {
      typeId: 'first-proposal',
      modelId: GAMMA,
      classifiedAt: PERIOD_START,
    });
    await proposal('second-proposal', inPeriod(0));
    await linkedFact('second-proposal', ALPHA, PERIOD_START);
    await proposal('early-proposal', inPeriod(-1));
    await linkedFact('early-proposal', ALPHA, PERIOD_START);
    await proposal('late-proposal', inPeriod(DAY_MS));
    await linkedFact('late-proposal', ALPHA, PERIOD_START);
    await proposal('scoped-type', inPeriod(HOUR_MS), 'scoping');
    await linkedFact('scoped-type', ALPHA, PERIOD_START);

    const rows = await qualityIndicators(db, PERIOD);

    expect(rows).toStrictEqual([
      { ...emptyRow(ALPHA), proposalsSubmitted: 1 },
      { ...emptyRow(BETA), proposalsSubmitted: 1 },
    ]);
    const stored = await db.select({ id: eventTypes.id }).from(eventTypes);
    expect(stored.map(({ id }) => id)).toContain('scoped-type');
  });

  it('[DET-56] [CL-DET-24] gives no row for a period in which nothing happened', async () => {
    const { db, detectedBy } = await seededDatabase();
    await detectedBy(ALPHA, inPeriod(-DAY_MS));

    await expect(qualityIndicators(db, PERIOD)).resolves.toStrictEqual([]);
  });
});

/** The scheduled starts of the first two games that the profiled player's cases measure, and the rows the tests point at. */
async function casesOf(db: Database, world: ProfiledPlayer) {
  const [first, second] = world.cases;
  const gameIds = world.cases.slice(0, 2).map(({ measuredGameId }) => measuredGameId ?? 0);
  const measured = await db
    .select({ id: games.id, startAt: games.scheduledStartAt })
    .from(games)
    .where(inArray(games.id, gameIds));
  const startOf = (gameId: number | null | undefined): number =>
    measured.find(({ id }) => id === gameId)?.startAt.getTime() ?? 0;
  return {
    firstStart: startOf(first?.measuredGameId),
    secondStart: startOf(second?.measuredGameId),
    secondCaseId: second?.id ?? 0,
    historicalEventId: world.events[0]?.id ?? 0,
  };
}

describe(
  'the dismissals among the quality indicators',
  { timeout: DATABASE_TEST_TIMEOUT_MS },
  () => {
    let db: Database;
    let detectedBy: ReturnType<typeof detector>;
    let close: () => Promise<void>;
    // The scheduled starts of the first two games that the profiled player's cases measure.
    let firstStart: number;
    let secondStart: number;
    let secondCaseId: number;
    let historicalEventId: number;

    beforeAll(async () => {
      const restoreClock = installFakeClock(fixedClock(NOW));
      const database = await createTestDatabase();
      db = database.db;
      close = async () => {
        restoreClock();
        await database.close();
      };
      const world = await profiledPlayer(db);
      const source = await insertPressSource(db);
      detectedBy = detector(db, source.id);
      const known = await casesOf(db, world);
      firstStart = known.firstStart;
      secondStart = known.secondStart;
      secondCaseId = known.secondCaseId;
      historicalEventId = known.historicalEventId;
    }, DATABASE_TEST_TIMEOUT_MS);
    afterAll(async () => close());

    const dismissal = async (
      playerEventId: number,
      at: number,
      reason: DismissalReason = 'not_an_event',
    ) =>
      insertEventStatusChange(db, {
        playerEventId,
        overrides: { changedAt: new Date(at), dismissalReason: reason },
      });

    // A detected event of `model`, created long after the season so that only its reference instant, a day
    // before the first game, finds the game it expects, in the case `caseId` if one is given, dismissed at `at`.
    const dismissedAt = async (
      at: number,
      options: Readonly<{
        model: string;
        reason?: DismissalReason;
        caseId?: number;
        referenceAt?: number;
      }>,
    ) => {
      const { model, reason, caseId, referenceAt = firstStart - DAY_MS } = options;
      const event = await detectedBy(model, new Date(NOW), {
        ...(caseId !== undefined && { caseId }),
        referenceAt: new Date(referenceAt),
      });
      await dismissal(event.id, at, reason);
      return event;
    };

    it('[DET-56] [CL-DET-15] [CA-DET-33] places a dismissal against the measured game’s scheduled start once established, even when an earlier game is expected', async () => {
      expect(firstStart).toBeLessThan(secondStart);
      const model = 'Epsilon/model-measured';
      // The game expected after the reference instant is the first one: only the measured game, the second, tells.
      for (const at of [
        firstStart + HOUR_MS,
        secondStart - 1,
        secondStart,
        secondStart + HOUR_MS,
      ]) {
        await dismissedAt(at, { model, caseId: secondCaseId });
      }

      const rows = await qualityIndicators(db, EVERY_TIME);

      expect(indicatorsOf(rows, model)?.dismissals).toStrictEqual([
        { reason: 'not_an_event', beforeTipOff: 2, afterTipOff: 2 },
      ]);
    });

    it('[DET-56] [CL-DET-15] places a dismissal against the expected game after the event’s reference instant when no game is measured, at or after its start being after', async () => {
      for (const at of [firstStart - HOUR_MS, firstStart - 1, firstStart, firstStart + 1]) {
        await dismissedAt(at, { model: BETA });
      }

      const rows = await qualityIndicators(db, EVERY_TIME);

      expect(indicatorsOf(rows, BETA)?.dismissals).toStrictEqual([
        { reason: 'not_an_event', beforeTipOff: 2, afterTipOff: 2 },
      ]);
    });

    it('[DET-56] [CL-DET-15] places the dismissals of one player against the expected game after the reference instant of each event', async () => {
      const model = 'Delta/model-two-references';
      // One day before the first game the expected game is the first; just after its start it is the next one.
      const beforeFirst = { model, referenceAt: firstStart - DAY_MS };
      const afterFirst = { model, referenceAt: firstStart + 1 };
      await dismissedAt(firstStart + HOUR_MS, beforeFirst);
      await dismissedAt(secondStart + HOUR_MS, afterFirst);
      await dismissedAt(firstStart + HOUR_MS, afterFirst);

      const rows = await qualityIndicators(db, EVERY_TIME);

      expect(indicatorsOf(rows, model)?.dismissals).toStrictEqual([
        { reason: 'not_an_event', beforeTipOff: 1, afterTipOff: 2 },
      ]);
    });

    it('[DET-56] [CL-DET-15] counts a dismissal as before the game when neither the measured nor an expected game is known', async () => {
      const farFuture = Date.UTC(2040, 0, 1);
      const event = await detectedBy(GAMMA, new Date(NOW), {
        referenceAt: new Date(farFuture),
      });
      await dismissal(event.id, farFuture + DAY_MS);

      const rows = await qualityIndicators(db, EVERY_TIME);

      expect(indicatorsOf(rows, GAMMA)?.dismissals).toStrictEqual([
        { reason: 'not_an_event', beforeTipOff: 1, afterTipOff: 0 },
      ]);
    });

    it('[DET-56] [CL-DET-24] [CA-DET-33] counts the events dismissed in the period by reason in the order of the codes, leaving out reinstatements and dismissals outside it', async () => {
      const model = 'Delta/model-tiny';
      const period = {
        from: toEpochMs(firstStart - 2 * HOUR_MS),
        to: toEpochMs(firstStart + 2 * HOUR_MS),
      };
      await dismissedAt(firstStart - HOUR_MS, { model, reason: 'not_an_event' });
      await dismissedAt(firstStart - 2 * HOUR_MS, { model, reason: 'not_an_event' });
      await dismissedAt(firstStart + HOUR_MS, { model, reason: 'not_an_event' });
      await dismissedAt(firstStart + 1, { model, reason: 'old_fact' });
      await dismissedAt(firstStart - 1, { model, reason: 'duplicate_of_historical_event' });
      await dismissedAt(firstStart - 2 * HOUR_MS - 1, { model, reason: 'old_fact' });
      await dismissedAt(firstStart + 2 * HOUR_MS, { model, reason: 'old_fact' });
      await dismissal(historicalEventId, firstStart, 'old_fact');
      // Reinstated in the period, an event that was dismissed before it: no dismissal of the period.
      const reinstated = await dismissedAt(firstStart - 3 * HOUR_MS, { model, reason: 'old_fact' });
      await insertEventStatusChange(db, {
        playerEventId: reinstated.id,
        overrides: {
          changedAt: new Date(firstStart + 1),
          toStatus: 'detected',
          dismissalReason: null,
        },
      });

      const rows = await qualityIndicators(db, period);

      // The world is shared: the other tests dismissed events of their own models in this window.
      // The dismissal of a historical event belongs to no detected event, so no row has no model.
      expect(indicatorsOf(rows, null)).toBeUndefined();
      expect(indicatorsOf(rows, model)).toStrictEqual({
        ...emptyRow(model),
        dismissals: [
          { reason: 'duplicate_of_historical_event', beforeTipOff: 1, afterTipOff: 0 },
          { reason: 'not_an_event', beforeTipOff: 2, afterTipOff: 1 },
          { reason: 'old_fact', beforeTipOff: 0, afterTipOff: 1 },
        ],
      });
    });

    it('[DET-56] [CA-DET-33] counts an event dismissed, reinstated and dismissed again once, by its latest dismissal of the period, and keeps a dismissal that a reinstatement followed', async () => {
      const model = 'Zeta/model-twice';
      const twice = await dismissedAt(firstStart - HOUR_MS, { model, reason: 'not_an_event' });
      await insertEventStatusChange(db, {
        playerEventId: twice.id,
        overrides: {
          changedAt: new Date(firstStart - HOUR_MS / 2),
          toStatus: 'detected',
          dismissalReason: null,
        },
      });
      await dismissal(twice.id, firstStart + HOUR_MS, 'old_fact');
      const reinstated = await dismissedAt(firstStart - 2 * HOUR_MS, {
        model,
        reason: 'duplicate_of_historical_event',
      });
      await insertEventStatusChange(db, {
        playerEventId: reinstated.id,
        overrides: {
          changedAt: new Date(firstStart - HOUR_MS),
          toStatus: 'detected',
          dismissalReason: null,
        },
      });

      const rows = await qualityIndicators(db, EVERY_TIME);

      expect(indicatorsOf(rows, model)?.dismissals).toStrictEqual([
        { reason: 'duplicate_of_historical_event', beforeTipOff: 1, afterTipOff: 0 },
        { reason: 'old_fact', beforeTipOff: 0, afterTipOff: 1 },
      ]);
    });
  },
);
