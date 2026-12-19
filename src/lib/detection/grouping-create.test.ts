import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import {
  articleAttachments,
  classificationFacts,
  createTestDatabase,
  eventMarks,
  events,
  parameterOverrides,
} from '@/lib/db';
import { validatedSheets } from '@/lib/taxonomy';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertArticle,
  insertArticlePart,
  insertClassificationFact,
  insertClassificationResult,
  insertEventType,
  insertPlayer,
  insertPressSource,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { createEvent, settingsOf, storeFact, templateDescription } from './grouping-create';

import type { CoverageGroup, WaitingFact } from './grouping-coverage';
import type { Fact, ModelFact, ResultSource, Settings } from './grouping-create';
import type { Database } from '@/lib/db';
import type { EpochMs } from '@/lib/time';

const HOUR_MS = 3_600_000;
// Friday 20 November 2026, 18:00 UTC; the article of Tuesday 17 November at 15:00 Paris time.
const NOW = toEpochMs(Date.UTC(2026, 10, 20, 18, 0));
const TUESDAY = toEpochMs(Date.UTC(2026, 10, 17, 14, 0));
const PARIS = 'Europe/Paris';
// Monday 16 November 2026, 23:30 UTC, which is Tuesday 00:30 in Paris.
const MONDAY_LATE_UTC = toEpochMs(Date.UTC(2026, 10, 16, 23, 30));
const OUTLET = 'Harbor City Hoops Daily';
const MEDIA_STORM = 'media-storm';
// The version of the media storm's sheet in force: a sheet modified since its validation.
const SHEET_VERSION = 2;
const DESCRIPTION = 'The guard drew wide coverage after his record night.';
const CLASSIFIED = { status: 'classified', queueEntryKind: null, queuedAt: null } as const;
const OWNER_RESULT = {
  origin: 'user',
  userAction: 'manual_classification',
  instructionsVersion: null,
  modelId: null,
  attemptNumber: null,
} as const;
const MODEL_COLUMNS: ModelFact = {
  eventTypeId: MEDIA_STORM,
  detectionConfidence: 85,
  description: DESCRIPTION,
  novelty: 'new_fact',
  designatedEventId: null,
  timingHintOn: null,
  injuryReturn: 'no',
  gameStakes: 'high',
  justification: 'The article reports the coverage of the record night.',
};
const OWNER_COLUMNS: ModelFact = {
  eventTypeId: MEDIA_STORM,
  detectionConfidence: null,
  description: null,
  novelty: null,
  designatedEventId: null,
  timingHintOn: null,
  injuryReturn: null,
  gameStakes: null,
  justification: null,
};

const modelFact = (columns: Partial<ModelFact> = {}): Fact => ({
  origin: 'model',
  columns: { ...MODEL_COLUMNS, ...columns },
  target: null,
  reportedAs: null,
});

describe('the description of a new event', () => {
  const article = { outletName: OUTLET, at: TUESDAY } as const;

  it('[DET-21] writes the type, the outlet and the date as a message designates the event', () => {
    expect(templateDescription('Media storm', { ...article, precision: 'exact' }, PARIS)).toBe(
      'Media storm, reported by Harbor City Hoops Daily on Tuesday 17 November 2026, 15:00 Paris time',
    );
    expect(
      templateDescription('Media storm', { ...article, precision: 'approximate' }, PARIS),
    ).toBe(
      'Media storm, reported by Harbor City Hoops Daily no later than Tuesday 17 November 2026',
    );
    expect(templateDescription('Media storm', { ...article, precision: 'none' }, PARIS)).toBe(
      'Media storm, reported by Harbor City Hoops Daily, date unknown',
    );
  });

  it('[DET-21] writes the day of an approximate date in the owner’s zone, not in UTC', () => {
    // Monday 16 November 2026, 23:30 UTC: already Tuesday in Paris.
    const lateMonday = {
      outletName: OUTLET,
      at: MONDAY_LATE_UTC,
      precision: 'approximate',
    } as const;
    expect(templateDescription('Media storm', lateMonday, PARIS)).toBe(
      'Media storm, reported by Harbor City Hoops Daily no later than Tuesday 17 November 2026',
    );
  });
});

describe('the creation of a detected event', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let playerId: string;
  let settings: Settings;

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(NOW)));
    const database = await createTestDatabase();
    onTestFinished(database.close);
    ({ db } = database);
    await insertEventType(db, {
      coverageThresholdOutlets: 3,
      coverageThresholdDays: 2,
      currentVersionNumber: SHEET_VERSION,
    });
    ({ id: playerId } = await insertPlayer(db));
    const sheets = await validatedSheets(db, 'classification');
    settings = {
      sheets: new Map(sheets.map((sheet) => [sheet.id, sheet])),
      thresholds: new Map([[MEDIA_STORM, { outlets: 3, days: 2 }]]),
      windowDays: 2,
      zone: PARIS,
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  /** A classified part of a new article of the player, with a result and no fact yet. */
  async function sourceAt(
    at: EpochMs,
    options: Readonly<{
      outletName?: string;
      precision?: ResultSource['precision'];
      isOwners?: boolean;
    }> = {},
  ): Promise<ResultSource> {
    const { outletName = OUTLET, precision = 'exact', isOwners = false } = options;
    const { id: pressSourceId } = await insertPressSource(db);
    const article = await insertArticle(db, {
      pressSourceId,
      overrides: {
        outletName,
        retainedPublishedAt: new Date(at),
        retainedPublishedAtPrecision: precision,
      },
    });
    const part = await insertArticlePart(db, {
      articleId: article.id,
      playerId,
      overrides: CLASSIFIED,
    });
    const result = await insertClassificationResult(db, {
      articlePartId: part.id,
      overrides: isOwners ? OWNER_RESULT : {},
    });
    return {
      resultId: result.id,
      partId: part.id,
      playerId,
      articleId: article.id,
      outletName,
      link: article.link,
      at,
      precision,
    };
  }

  /** A fact of a new result of the source's part waiting for the coverage threshold. */
  async function waitingOf(
    source: ResultSource,
    columns: Readonly<{ detectionConfidence: number; description: string | null }>,
  ): Promise<WaitingFact> {
    const result = await insertClassificationResult(db, { articlePartId: source.partId });
    const fact = await insertClassificationFact(db, {
      classificationResultId: result.id,
      overrides: {
        ...columns,
        notRelevantReason: 'below_coverage_threshold',
        injuryReturn: 'yes',
        gameStakes: 'unknown',
      },
    });
    return {
      ...source,
      factId: fact.id,
      resultId: result.id,
      ...columns,
      injuryReturn: 'yes',
      gameStakes: 'unknown',
    };
  }

  const create = async (
    source: ResultSource,
    fact: Fact,
    options: Readonly<{ group?: CoverageGroup<ResultSource>; possibleDuplicate?: boolean }> = {},
  ) => {
    const { group = null, possibleDuplicate = false } = options;
    return db.transaction(async (tx) =>
      createEvent(tx, { source, fact, group, settings, possibleDuplicate }),
    );
  };
  const eventRow = async (id: number) => {
    const [row] = await db.select().from(events).where(eq(events.id, id));
    return row;
  };
  const marksOf = async (id: number) => {
    const rows = await db
      .select({ mark: eventMarks.mark })
      .from(eventMarks)
      .where(eq(eventMarks.playerEventId, id));
    return rows.map(({ mark }) => mark);
  };
  const attachmentsOf = async (id: number) =>
    db
      .select({
        articleId: articleAttachments.articleId,
        classificationFactId: articleAttachments.classificationFactId,
        isReference: articleAttachments.isReference,
      })
      .from(articleAttachments)
      .where(eq(articleAttachments.playerEventId, id))
      .orderBy(articleAttachments.articleId);
  const factsOf = async (resultId: number) =>
    db
      .select({
        id: classificationFacts.id,
        outcome: classificationFacts.outcome,
        notRelevantReason: classificationFacts.notRelevantReason,
        supersededIntoEventId: classificationFacts.supersededIntoEventId,
        description: classificationFacts.description,
      })
      .from(classificationFacts)
      .where(eq(classificationFacts.classificationResultId, resultId));

  it('[DET-17] [DET-30] [CL-DET-07] creates the event of a model’s fact, dated at its article with its precision', async () => {
    const source = await sourceAt(TUESDAY, { precision: 'approximate' });
    const eventId = await create(source, modelFact());
    expect(await eventRow(eventId)).toMatchObject({
      playerId,
      origin: 'detected',
      eventTypeId: MEDIA_STORM,
      sheetEventTypeId: MEDIA_STORM,
      sheetVersionNumber: SHEET_VERSION,
      referenceAt: new Date(TUESDAY),
      referenceDatePrecision: 'approximate',
      referenceDateRule: 'earliest_source',
      description: DESCRIPTION,
      injuryReturn: 'no',
      injuryReturnOrigin: 'classification',
      gameStakes: 'high',
      gameStakesOrigin: 'classification',
      detectionConfidence: 85,
      classificationOrigin: 'model',
      detectedStatus: 'detected',
      rowVersion: 1,
    });
    expect(await marksOf(eventId)).toStrictEqual([]);
    const [fact] = await factsOf(source.resultId);
    expect(fact).toMatchObject({ outcome: 'attached', notRelevantReason: null, description: null });
    expect(await attachmentsOf(eventId)).toStrictEqual([
      { articleId: source.articleId, classificationFactId: fact?.id, isReference: true },
    ]);
  });

  it('[DET-21] gives a missing or refused description way to the template in the owner’s zone, and marks the event', async () => {
    const missing = await create(await sourceAt(TUESDAY), modelFact({ description: null }));
    const quoted = await create(
      await sourceAt(TUESDAY, { precision: 'none' }),
      modelFact({ description: 'He said "enough" after the game.' }),
    );
    expect(await eventRow(missing)).toMatchObject({
      description:
        'Media storm, reported by Harbor City Hoops Daily on Tuesday 17 November 2026, 15:00 Paris time',
    });
    expect(await eventRow(quoted)).toMatchObject({
      description: 'Media storm, reported by Harbor City Hoops Daily, date unknown',
    });
    expect(await marksOf(missing)).toStrictEqual(['description_to_review']);
    expect(await marksOf(quoted)).toStrictEqual(['description_to_review']);
    settings = { ...settings, zone: 'America/Los_Angeles' };
    const inLosAngeles = await create(await sourceAt(TUESDAY), modelFact({ description: null }));
    expect(await eventRow(inLosAngeles)).toMatchObject({
      description:
        'Media storm, reported by Harbor City Hoops Daily on Tuesday 17 November 2026, 06:00 Los Angeles time',
    });
  });

  it('[DET-21] falls back to the type’s name when the filled template breaks the rules, the event still created', async () => {
    const source = await sourceAt(TUESDAY, { outletName: 'The "Courtside" Daily' });
    const eventId = await create(source, modelFact({ description: null }));
    expect(await eventRow(eventId)).toMatchObject({ description: 'Media storm' });
    expect(await marksOf(eventId)).toStrictEqual(['description_to_review']);
  });

  it('[CL-DET-07] creates the event of a model’s fact without a confidence with none, never a zero', async () => {
    const eventId = await create(await sourceAt(TUESDAY), modelFact({ detectionConfidence: null }));
    // Created as its refresh would leave it: the refresh changes nothing, so the version stays.
    expect(await eventRow(eventId)).toMatchObject({
      detectionConfidence: null,
      classificationOrigin: 'model',
      rowVersion: 1,
    });
  });

  it('[CL-DET-07] creates the owner’s event with the template, no confidence, no mark and an unknown context', async () => {
    const source = await sourceAt(TUESDAY, { isOwners: true });
    const owners: Fact = { origin: 'user', columns: OWNER_COLUMNS, target: null, reportedAs: null };
    const eventId = await create(source, owners, { possibleDuplicate: true });
    expect(await eventRow(eventId)).toMatchObject({
      description:
        'Media storm, reported by Harbor City Hoops Daily on Tuesday 17 November 2026, 15:00 Paris time',
      detectionConfidence: null,
      classificationOrigin: 'user',
      injuryReturn: 'unknown',
      injuryReturnOrigin: null,
      gameStakes: 'unknown',
      gameStakesOrigin: null,
    });
    expect(await marksOf(eventId)).toStrictEqual(['possible_historical_duplicate']);
  });

  it('[SEN-18] gives a context indication the model left unknown, or did not give, no origin', async () => {
    const unknownInjury = await create(
      await sourceAt(TUESDAY),
      modelFact({ injuryReturn: 'unknown', gameStakes: null }),
    );
    const unknownStakes = await create(
      await sourceAt(TUESDAY),
      modelFact({ injuryReturn: null, gameStakes: 'unknown' }),
    );
    const unknown = { value: 'unknown', origin: null };
    for (const eventId of [unknownInjury, unknownStakes]) {
      const row = await eventRow(eventId);
      expect([
        { value: row?.injuryReturn, origin: row?.injuryReturnOrigin },
        { value: row?.gameStakes, origin: row?.gameStakesOrigin },
      ]).toStrictEqual([unknown, unknown]);
    }
  });

  it('[CL-IMP-34] [DET-21] [CL-DET-27] reads the sheets, their thresholds, the window and the owner’s zone at each grouping', async () => {
    const setParameter = async (
      parameterKey: 'display.timeZone' | 'imports.duplicateMaxDateGapDays',
      value: string | number,
    ) =>
      db
        .insert(parameterOverrides)
        .values({ parameterKey, value })
        .onConflictDoUpdate({ target: parameterOverrides.parameterKey, set: { value } });
    await setParameter('imports.duplicateMaxDateGapDays', 5);
    await setParameter('display.timeZone', 'America/Los_Angeles');
    const read = await db.transaction(async (tx) => settingsOf(tx));
    expect({ ...read, sheets: [...read.sheets.values()].map(({ id }) => id) }).toStrictEqual({
      sheets: [MEDIA_STORM],
      thresholds: new Map([[MEDIA_STORM, { outlets: 3, days: 2 }]]),
      windowDays: 5,
      zone: 'America/Los_Angeles',
    });
    await setParameter('imports.duplicateMaxDateGapDays', 0);
    expect(await db.transaction(async (tx) => settingsOf(tx))).toMatchObject({ windowDays: 0 });
  });

  it('[CL-DET-27] [CL-DET-03] creates a group’s event at its reference article, each article attached once', async () => {
    const first = await sourceAt(TUESDAY, { outletName: 'Outlet A' });
    const early = await waitingOf(first, {
      detectionConfidence: 75,
      description: 'A first outlet reported it.',
    });
    const again = await waitingOf(first, {
      detectionConfidence: 95,
      description: 'Again reported.',
    });
    const newcomer = await sourceAt(toEpochMs(TUESDAY + 6 * HOUR_MS), { outletName: 'Outlet C' });
    const reaching = await waitingOf(
      await sourceAt(toEpochMs(TUESDAY + 12 * HOUR_MS), { outletName: 'Outlet B' }),
      {
        detectionConfidence: 90,
        description: 'A third outlet reported the coverage.',
      },
    );
    const group = { reference: reaching, members: [early, again, reaching] };
    const eventId = await create(newcomer, modelFact({ detectionConfidence: 70 }), { group });
    expect(await eventRow(eventId)).toMatchObject({
      referenceAt: new Date(reaching.at),
      referenceDateRule: 'coverage_threshold',
      description: 'A third outlet reported the coverage.',
      injuryReturn: 'yes',
      injuryReturnOrigin: 'classification',
      gameStakes: 'unknown',
      gameStakesOrigin: null,
      // The superseded fact, of an article already attached, counts for nothing.
      detectionConfidence: 90,
      rowVersion: 1,
    });
    const [stored] = await factsOf(newcomer.resultId);
    expect(await attachmentsOf(eventId)).toStrictEqual([
      { articleId: first.articleId, classificationFactId: early.factId, isReference: false },
      { articleId: newcomer.articleId, classificationFactId: stored?.id, isReference: false },
      { articleId: reaching.articleId, classificationFactId: reaching.factId, isReference: true },
    ]);
    expect(await factsOf(again.resultId)).toStrictEqual([
      {
        id: again.factId,
        outcome: 'superseded',
        notRelevantReason: null,
        supersededIntoEventId: eventId,
        description: null,
      },
    ]);
    expect(await factsOf(early.resultId)).toMatchObject([
      { outcome: 'attached', notRelevantReason: null, description: null },
    ]);
  });

  it('[CL-DET-03] [CL-DET-27] attaches the article through the new fact, a waiting fact of the same article superseded', async () => {
    const shared = await sourceAt(TUESDAY, { outletName: 'Outlet A' });
    const waiting = await waitingOf(shared, {
      detectionConfidence: 75,
      description: 'The same outlet reported it first.',
    });
    const reaching = await waitingOf(
      await sourceAt(toEpochMs(TUESDAY + HOUR_MS), { outletName: 'Outlet B' }),
      { detectionConfidence: 80, description: 'A second outlet reported it.' },
    );
    // A new result of the same part, at the same instant as the waiting fact.
    const { id: resultId } = await insertClassificationResult(db, { articlePartId: shared.partId });
    const newcomer = { ...shared, resultId };
    const group = { reference: reaching, members: [waiting, reaching] };
    const eventId = await create(newcomer, modelFact(), { group });
    const [stored] = await factsOf(newcomer.resultId);
    expect(await attachmentsOf(eventId)).toStrictEqual([
      { articleId: shared.articleId, classificationFactId: stored?.id, isReference: false },
      { articleId: reaching.articleId, classificationFactId: reaching.factId, isReference: true },
    ]);
    expect(await factsOf(waiting.resultId)).toMatchObject([
      {
        id: waiting.factId,
        outcome: 'superseded',
        supersededIntoEventId: eventId,
        description: null,
      },
    ]);
  });

  it('[CL-DET-02] stores a fact of the result with its outcome', async () => {
    const source = await sourceAt(TUESDAY);
    const factId = await db.transaction(async (tx) =>
      storeFact(
        tx,
        { source, fact: modelFact() },
        {
          outcome: 'not_relevant',
          notRelevantReason: 'below_coverage_threshold',
        },
      ),
    );
    expect(await factsOf(source.resultId)).toStrictEqual([
      {
        id: factId,
        outcome: 'not_relevant',
        notRelevantReason: 'below_coverage_threshold',
        supersededIntoEventId: null,
        description: DESCRIPTION,
      },
    ]);
  });

  it('[DET-17] refuses, as a bug, a fact of a type whose sheet is not validated', async () => {
    const source = await sourceAt(TUESDAY);
    await expect(create(source, modelFact({ eventTypeId: 'unknown-type' }))).rejects.toThrow(
      'Grouping creates an event of a type whose sheet is not validated.',
    );
    expect(await factsOf(source.resultId)).toStrictEqual([]);
  });
});
