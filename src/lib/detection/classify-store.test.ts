import { asc, eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';
import { z } from 'zod';

import {
  articleParts,
  articles,
  classificationFacts,
  classificationResults,
  createTestDatabase,
  events,
  eventTypes,
  followedPlayers,
  outboxFacts,
  recalculationJobs,
} from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertArticle,
  insertArticlePart,
  insertEventType,
  insertPlayer,
  insertPressSource,
  insertWithdrawalFingerprint,
  leaguePlayerId,
  MEDIA_STORM,
  setOwnerParam,
} from '@/lib/testing';
import { fixedClock, installFakeClock, now, toEpochMs } from '@/lib/time';

import { storeItem } from './classify-store';

import type { PartOutcome, SubmittedPart } from './classify-outcomes';
import type { ClassifiedItem, StoredItem } from './classify-store';
import type { ArticlePartRow, NewArticlePartRow } from './types';
import type { CheckedFact, CheckedValidatedTypeFact } from '@/lib/ai-exchange';
import type { Database, Transaction } from '@/lib/db';
import type { EpochMs } from '@/lib/time';

const HOUR_MS = 3_600_000;
// Friday 20 November 2026, 18:00 UTC; the articles are of Tuesday 17 November.
const NOW = toEpochMs(Date.UTC(2026, 10, 20, 18));
const TUESDAY_14 = toEpochMs(Date.UTC(2026, 10, 17, 14));
const TUESDAY_11 = toEpochMs(Date.UTC(2026, 10, 17, 11));
const QUEUED_AT = new Date(NOW - HOUR_MS);
const FIRST = leaguePlayerId('p01');
const SECOND = leaguePlayerId('p02');
const PUBLIC_FEUD = 'public-feud';
const PASS_ID = '6f1c2d3e-4a5b-4c6d-8e7f-90a1b2c3d4e5';
const MODEL_ID = 'groq/openai/gpt-oss-120b';
const SENT_TYPES = [
  { eventTypeId: MEDIA_STORM, sheetVersion: 1 },
  { eventTypeId: PUBLIC_FEUD, sheetVersion: 3 },
];
const AN_ID: unknown = expect.any(Number);
const DESCRIPTION = 'The guard drew wide coverage after a record night.';
const JUSTIFICATION = 'Four outlets wrote about the guard within a day.';
const FACT: CheckedValidatedTypeFact = {
  kind: 'validated_type',
  eventTypeId: MEDIA_STORM,
  detectionConfidence: 85,
  description: { kept: true, text: DESCRIPTION },
  novelty: 'new_fact',
  playerEventId: null,
  timingHintOn: null,
  context: { injuryReturn: 'no', gameStakes: 'unknown' },
  justification: { kept: true, text: JUSTIFICATION },
};
const NEW_TYPE: CheckedFact = {
  kind: 'new_type',
  suggestedTypeName: { kept: true, text: 'Courtside heckling' },
  suggestedTypeDefinition: { kept: true, text: 'Spectators insult the player during a game.' },
  justification: { kept: true, text: 'No validated type covers insults from the crowd.' },
};
const NO_COUNTS: StoredItem['counters'] = {
  articlesClassified: 0,
  articlesClassifiedWithoutFact: 0,
  articlesFailed: 0,
  eventsCreated: 0,
  factsAttachedToExistingEvent: 0,
  factsBelowThreshold: 0,
  factsBelowCoverageThreshold: 0,
  factsOld: 0,
  factsAlreadyReportedByBacktest: 0,
  proposalsSubmitted: 0,
  occurrencesAdded: 0,
  descriptionsReplaced: 0,
};
const NOTHING: StoredItem = { createdEventIds: [], attachedEventIds: [], counters: NO_COUNTS };
/** What an item gave whose article was classified and that added `counts`. */
const classifiedWith = (counts: Partial<StoredItem['counters']>): StoredItem => ({
  ...NOTHING,
  counters: { ...NO_COUNTS, articlesClassified: 1, ...counts },
});

const answered = (
  part: SubmittedPart,
  facts: readonly CheckedFact[],
  attemptNumber = 1,
): PartOutcome => ({ part, kind: 'answered', facts, modelId: MODEL_ID, attemptNumber });
const waiting = (part: SubmittedPart): PartOutcome => ({ part, kind: 'waiting', attempts: 1 });
const itemOf = (outcomes: readonly PartOutcome[]): ClassifiedItem => ({
  outcomes,
  validatedTypes: SENT_TYPES,
  passId: PASS_ID,
});
const failed = (part: SubmittedPart): PartOutcome => ({ part, kind: 'failed', attempts: 2 });

const textRow = z.object({ text: z.string() });
const textRows = z.object({ rows: z.array(textRow) });
/** Every row of every table of the database, each led by the name of its table, in one order. */
async function everyRow(db: Database): Promise<readonly string[]> {
  const tables = textRows.parse(
    await db.execute(
      sql`select table_name as text from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'`,
    ),
  );
  const selects = tables.rows.map(
    ({ text }) =>
      sql`select ${text}::text || ' ' || row_to_json(t)::text as text from ${sql.identifier(text)} t`,
  );
  const union = sql.join(selects, sql` union all `);
  const read = await db.execute(sql`${union} order by 1`);
  return textRows.parse(read).rows.map(({ text }) => text);
}

/** Adds each statement that the transaction sends to `statements`, with its parameters. */
function recordStatements(tx: Transaction, statements: string[]): void {
  const logQuery = (query: string, params: readonly unknown[]) => {
    statements.push(`${query} ${JSON.stringify(params)}`);
  };
  Object.assign(tx._.session, { logger: { logQuery } });
}

describe('storeItem', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let pressSourceId: number;

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(NOW)));
    const database = await createTestDatabase();
    onTestFinished(database.close);
    ({ db } = database);
    await insertEventType(db);
    await insertEventType(db, { id: PUBLIC_FEUD, name: 'Public feud' });
    await insertPlayer(db);
    await insertPlayer(db, { source: 'p02' });
    ({ id: pressSourceId } = await insertPressSource(db));
  }, DATABASE_TEST_TIMEOUT_MS);

  /** A part that awaits its classification, of `player`, on `articleId` or on a new article of `at`. */
  async function queued(
    given: Readonly<{ articleId?: number; player?: string; at?: EpochMs }> = {},
    overrides: Partial<NewArticlePartRow> = {},
  ): Promise<ArticlePartRow> {
    const retainedPublishedAt = new Date(given.at ?? TUESDAY_14);
    const article = { retainedPublishedAt, processingStatus: 'awaiting_classification' } as const;
    const { id: articleId } =
      given.articleId === undefined
        ? await insertArticle(db, { pressSourceId, overrides: article })
        : { id: given.articleId };
    return insertArticlePart(db, {
      articleId,
      playerId: given.player ?? FIRST,
      overrides: { queuedAt: QUEUED_AT, ...overrides },
    });
  }

  const store = async (...outcomes: readonly PartOutcome[]): Promise<StoredItem> =>
    db.transaction(async (tx) => storeItem(tx, itemOf(outcomes)));
  const setPart = async (part: ArticlePartRow, columns: Partial<NewArticlePartRow>) => {
    await db.update(articleParts).set(columns).where(eq(articleParts.id, part.id));
  };
  const erased = async (part: ArticlePartRow) => {
    await db.delete(articleParts).where(eq(articleParts.id, part.id));
  };
  const classified = async (part: ArticlePartRow) =>
    setPart(part, { status: 'classified', queueEntryKind: null, queuedAt: null });
  const queuedAgain = async (part: ArticlePartRow) => {
    const later = fixedClock(toEpochMs(NOW + HOUR_MS));
    onTestFinished(installFakeClock(later));
    const queuedAt = new Date(now());
    await setPart(part, { queueEntryKind: 'owner_request', queuedAt, cycleAttempts: 0 });
  };
  const partRow = async (id: number) => {
    const [row] = await db.select().from(articleParts).where(eq(articleParts.id, id));
    return row;
  };
  const allResults = async () =>
    db.select().from(classificationResults).orderBy(asc(classificationResults.id));
  const allFacts = async () =>
    db.select().from(classificationFacts).orderBy(asc(classificationFacts.id));
  const allEvents = async () => db.select().from(events).orderBy(asc(events.id));
  const articleRow = async (id: number) => {
    const [row] = await db
      .select({
        status: articles.processingStatus,
        reasons: articles.notRelevantReasons,
        clock: articles.retentionClockStartedAt,
      })
      .from(articles)
      .where(eq(articles.id, id));
    return row;
  };
  /** The one event that the item of these outcomes creates. */
  async function eventCreatedBy(...outcomes: readonly PartOutcome[]): Promise<number> {
    const { createdEventIds } = await store(...outcomes);
    const [eventId] = createdEventIds;
    if (eventId === undefined || createdEventIds.length > 1) {
      throw new Error('The item did not create exactly one event.');
    }
    return eventId;
  }

  it('[DET-24] [CA-DET-13] creates no event of a fact at 65 under a threshold of 70, and keeps its answer readable', async () => {
    await setOwnerParam(db, 'detection.threshold', 70);
    const part = await queued();

    const stored = await store(answered(part, [{ ...FACT, detectionConfidence: 65 }]));

    expect(stored).toStrictEqual(classifiedWith({ factsBelowThreshold: 1 }));
    expect(await allEvents()).toStrictEqual([]);
    expect(await articleRow(part.articleId)).toStrictEqual({
      status: 'not_relevant',
      reasons: ['below_threshold'],
      clock: new Date(NOW),
    });
    expect(await allFacts()).toMatchObject([
      {
        eventTypeId: MEDIA_STORM,
        detectionConfidence: 65,
        description: DESCRIPTION,
        justification: JUSTIFICATION,
        outcome: 'not_relevant',
        notRelevantReason: 'below_threshold',
      },
    ]);
  });

  it('[DET-20] [CA-DET-12] creates no event of an old fact at 90, and makes its article not relevant', async () => {
    const part = await queued();
    const old = { ...FACT, detectionConfidence: 90, novelty: 'old_fact' } as const;

    expect(await store(answered(part, [old]))).toStrictEqual(classifiedWith({ factsOld: 1 }));

    expect(await allEvents()).toStrictEqual([]);
    expect(await articleRow(part.articleId)).toMatchObject({
      status: 'not_relevant',
      reasons: ['old_fact'],
    });
  });

  it('[DET-26] [CA-DET-14] leaves the events created under a threshold of 70 as they were once it is 80, which holds for the next article alone', async () => {
    await setOwnerParam(db, 'detection.threshold', 70);
    await store(answered(await queued(), [{ ...FACT, detectionConfidence: 75 }]));
    await store(answered(await queued(), [{ ...FACT, detectionConfidence: 90 }]));
    const rows = await everyRow(db);
    const before = rows.filter((row) => /^(?:events|classification_|article_)/u.test(row));

    await setOwnerParam(db, 'detection.threshold', 80);
    const next = await store(answered(await queued(), [{ ...FACT, detectionConfidence: 75 }]));

    expect(next).toStrictEqual(classifiedWith({ factsBelowThreshold: 1 }));
    expect(await allEvents()).toMatchObject([
      { detectionConfidence: 75, detectedStatus: 'detected' },
      { detectionConfidence: 90, detectedStatus: 'detected' },
    ]);
    const after = new Set(await everyRow(db));
    expect(before.filter((row) => !after.has(row))).toStrictEqual([]);
  });

  it('[DET-53] stores the result with its whole provenance, at the second attempt, and takes its part out of the queue', async () => {
    const part = await queued({}, { cycleAttempts: 1 });

    await store(answered(part, [FACT], 2));

    expect(await allResults()).toStrictEqual([
      {
        id: AN_ID,
        articlePartId: part.id,
        origin: 'model',
        userAction: null,
        classifiedAt: new Date(NOW),
        instructionsVersion: '1.0',
        modelId: 'groq/openai/gpt-oss-120b',
        attemptNumber: 2,
        validatedTypes: [
          { eventTypeId: MEDIA_STORM, sheetVersion: 1 },
          { eventTypeId: PUBLIC_FEUD, sheetVersion: 3 },
        ],
        playerCorrectedAt: null,
      },
    ]);
    expect(await partRow(part.id)).toStrictEqual({
      ...part,
      status: 'classified',
      queueEntryKind: null,
      queuedAt: null,
      cycleAttempts: 2,
    });
  });

  it('[DET-22] keeps a part without a usable answer at its place with its attempts, and marks the one that has none left', async () => {
    const first = await queued();
    const second = await queued({ articleId: first.articleId, player: SECOND });
    const other = await queued();

    const stored = await store(answered(first, []), failed(second));

    expect(stored).toStrictEqual(
      classifiedWith({ articlesClassifiedWithoutFact: 1, articlesFailed: 1 }),
    );
    expect(await store(waiting(other))).toStrictEqual(NOTHING);
    expect(await partRow(first.id)).toMatchObject({
      status: 'classified',
      notRelevantReason: 'no_fact',
    });
    expect([await partRow(second.id), await partRow(other.id)]).toStrictEqual([
      { ...second, cycleAttempts: 2, classificationFailedAt: new Date(NOW) },
      { ...other, cycleAttempts: 1 },
    ]);
    expect(await articleRow(first.articleId)).toMatchObject({ status: 'awaiting_classification' });
  });

  it('[CL-DET-01] attaches the article of two players when the fact of one is attached and that of the other below the threshold', async () => {
    const first = await queued();
    const second = await queued({ articleId: first.articleId, player: SECOND });

    const stored = await store(
      answered(first, [FACT]),
      answered(second, [{ ...FACT, detectionConfidence: 40 }]),
    );

    expect(stored).toStrictEqual({
      ...classifiedWith({ eventsCreated: 1, factsBelowThreshold: 1 }),
      createdEventIds: [AN_ID],
    });
    expect(await articleRow(first.articleId)).toStrictEqual({
      status: 'attached',
      reasons: ['below_threshold'],
      clock: null,
    });
  });

  it('[CL-DET-25] counts an article as classified without fact only when no part classified holds one', async () => {
    const first = await queued();
    const second = await queued({ articleId: first.articleId, player: SECOND });

    expect(await store(answered(first, []), answered(second, [FACT]))).toMatchObject({
      counters: { articlesClassified: 1, articlesClassifiedWithoutFact: 0, eventsCreated: 1 },
    });
  });

  it('[DET-31] gives apart the existing event that gains an older article, whose move records one recalculation, and the events created', async () => {
    const eventId = await eventCreatedBy(answered(await queued(), [FACT]));
    const older = await queued({ at: TUESDAY_11 });
    const beside = await queued({ articleId: older.articleId, player: SECOND });
    const known = { ...FACT, novelty: 'known_event', playerEventId: String(eventId) } as const;

    const stored = await store(answered(older, [known]), answered(beside, [FACT]));

    const [first, second] = await allEvents();
    expect(stored).toStrictEqual({
      createdEventIds: [second?.id],
      attachedEventIds: [eventId],
      counters: {
        ...NO_COUNTS,
        articlesClassified: 1,
        eventsCreated: 1,
        factsAttachedToExistingEvent: 1,
      },
    });
    expect(first).toMatchObject({ id: eventId, referenceAt: new Date(TUESDAY_11) });
    expect(second).toMatchObject({ playerId: SECOND });
    expect(
      await db
        .select({ cause: recalculationJobs.cause, playerIds: recalculationJobs.playerIds })
        .from(recalculationJobs),
    ).toStrictEqual([{ cause: 'event_corrected_or_removed', playerIds: [FIRST] }]);
  });

  it('[CL-DET-21] [CL-COL-16] stores nothing of an answer that matches a withdrawal fingerprint, its new-type fact included, and stores the other part', async () => {
    const first = await queued();
    const second = await queued({ articleId: first.articleId, player: SECOND });
    const subject = { playerId: FIRST, eventTypeId: MEDIA_STORM, reference: TUESDAY_14 };
    await insertWithdrawalFingerprint(db, subject);
    const types = await db.$count(eventTypes);

    const stored = await store(answered(first, [FACT, NEW_TYPE]), answered(second, [FACT]));

    expect(stored).toStrictEqual({
      ...classifiedWith({ eventsCreated: 1 }),
      createdEventIds: [AN_ID],
    });
    expect(await partRow(first.id)).toBeUndefined();
    expect(await allResults()).toMatchObject([{ articlePartId: second.id }]);
    expect(await allFacts()).toMatchObject([{ kind: 'validated_type', outcome: 'attached' }]);
    expect([await db.$count(eventTypes), await db.$count(outboxFacts)]).toStrictEqual([types, 0]);
  });

  it('[CL-COL-16] counts nothing of an article that a fingerprint erased with the result of its other part', async () => {
    const first = await queued();
    const second = await queued({ articleId: first.articleId, player: SECOND });
    const subject = { playerId: SECOND, eventTypeId: MEDIA_STORM, reference: TUESDAY_14 };
    await insertWithdrawalFingerprint(db, subject);

    expect(await store(answered(first, []), answered(second, [FACT]))).toStrictEqual(NOTHING);

    expect(await articleRow(first.articleId)).toBeUndefined();
    expect(await allResults()).toStrictEqual([]);
  });

  describe('a part judged again', () => {
    const withFact = (part: SubmittedPart) => answered(part, [FACT, NEW_TYPE], 2);

    it.each([
      { meanwhile: 'erased', change: erased, kind: 'an answer', outcomeOf: withFact },
      { meanwhile: 'classified', change: classified, kind: 'an answer', outcomeOf: withFact },
      { meanwhile: 'classified', change: classified, kind: 'a failure', outcomeOf: failed },
      { meanwhile: 'queued again', change: queuedAgain, kind: 'an answer', outcomeOf: withFact },
      { meanwhile: 'queued again', change: queuedAgain, kind: 'a failure', outcomeOf: failed },
      { meanwhile: 'queued again', change: queuedAgain, kind: 'a wait', outcomeOf: waiting },
    ])(
      '[CL-DET-03] writes nothing of $kind for a part $meanwhile during the call',
      async ({ change, outcomeOf }) => {
        const submitted = await queued({}, { cycleAttempts: 1 });
        await change(submitted);
        const before = await everyRow(db);

        expect(await store(outcomeOf(submitted))).toStrictEqual(NOTHING);

        expect(await everyRow(db)).toStrictEqual(before);
      },
    );

    it('[CL-DET-03] writes nothing of an answer for a part that no longer had a place in the queue', async () => {
      const submitted = await queued(
        {},
        { status: 'classified', queueEntryKind: null, queuedAt: null },
      );
      const before = await everyRow(db);

      expect(await store(withFact(submitted))).toStrictEqual(NOTHING);

      expect(await everyRow(db)).toStrictEqual(before);
    });

    it.each([
      { status: 'paused', kind: 'an answer', outcomeOf: withFact },
      { status: 'withdrawn', kind: 'a wait', outcomeOf: waiting },
      { status: 'paused', kind: 'a failure', outcomeOf: failed },
    ] as const)(
      '[CL-DET-23] closes the part of a player $status during the call, dropping $kind',
      async ({ status, outcomeOf }) => {
        const part = await queued({}, { cycleAttempts: 1, classificationFailedAt: QUEUED_AT });
        await db.update(followedPlayers).set({ status }).where(eq(followedPlayers.id, FIRST));

        expect(await store(outcomeOf(part))).toStrictEqual(NOTHING);

        expect(await partRow(part.id)).toStrictEqual({
          ...part,
          status: 'closed',
          queueEntryKind: null,
          queuedAt: null,
          classificationFailedAt: null,
          notRelevantReason: 'no_followed_player',
        });
        expect(await articleRow(part.articleId)).toStrictEqual({
          status: 'not_relevant',
          reasons: ['no_followed_player'],
          clock: new Date(NOW),
        });
        expect([await allResults(), await allEvents()]).toStrictEqual([[], []]);
      },
    );

    it.each([
      {
        change: 'a type withdrawn',
        named: { ...FACT, eventTypeId: PUBLIC_FEUD, detectionConfidence: 40 },
      },
      {
        // As if the proposal that the list held had been validated.
        change: 'an entry validated',
        named: { kind: 'known_entry', eventTypeId: MEDIA_STORM, justification: { kept: false } },
      },
    ] as const)(
      '[DET-22] writes nothing of an answer that names $change during the call, uses no attempt for it, and stores the other part',
      async ({ named }) => {
        const first = await queued({}, { cycleAttempts: 1 });
        const second = await queued({ articleId: first.articleId, player: SECOND });
        await db
          .update(eventTypes)
          .set({ status: 'withdrawn', withdrawalReasonKind: 'entered', withdrawalReason: 'Vague.' })
          .where(eq(eventTypes.id, PUBLIC_FEUD));

        const stored = await store(answered(first, [FACT, named], 2), answered(second, [FACT]));

        expect(stored).toStrictEqual({
          ...classifiedWith({ eventsCreated: 1 }),
          createdEventIds: [AN_ID],
        });
        expect(await partRow(first.id)).toStrictEqual(first);
        expect(await allEvents()).toMatchObject([{ playerId: SECOND }]);
        expect(await allResults()).toMatchObject([{ articlePartId: second.id }]);
        expect(await allFacts()).toHaveLength(1);
      },
    );
  });

  it('[DET-22] leaves every row as it was when the caller throws after the item is stored', async () => {
    const part = await queued();
    const before = await everyRow(db);

    const item = itemOf([answered(part, [FACT, NEW_TYPE])]);
    const storing = db.transaction(async (tx) => {
      const { counters } = await storeItem(tx, item);
      throw new Error(`The routing failed after ${String(counters.eventsCreated)} event.`);
    });

    await expect(storing).rejects.toThrow('The routing failed after 1 event.');
    expect(await everyRow(db)).toStrictEqual(before);
  });

  it('[CL-BKT-32] locks the rows of the parts first, in one statement and in ascending id, and no other row', async () => {
    const first = await queued();
    const second = await queued({ articleId: first.articleId, player: SECOND });
    const statements: string[] = [];

    await db.transaction(async (tx) => {
      recordStatements(tx, statements);
      await storeItem(tx, itemOf([waiting(second), waiting(first)]));
    });

    const lock = `select "id", "status", "queued_at" from "article_parts" where "article_parts"."id" in ($1, $2) order by "article_parts"."id" asc for update ${JSON.stringify([second.id, first.id])}`;
    expect(statements[0]).toBe(lock);
    expect(
      statements.filter((statement) => / for (?:update|no key|share)/u.test(statement)),
    ).toHaveLength(1);
  });
});
