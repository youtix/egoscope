import { asc, eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { z } from 'zod';

import { checkAnswer } from '@/lib/ai-exchange';
import {
  articleAttachments,
  articleParts,
  articles,
  classificationFacts,
  createTestDatabase,
  eventMarks,
  events,
  eventTypes,
  outboxFacts,
  typeOccurrences,
} from '@/lib/db';
import { err } from '@/lib/result';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertArticle,
  insertArticlePart,
  insertDetectedEvent,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertPlayer,
  insertPressSource,
  insertRequest,
  leaguePlayerId,
  MEDIA_STORM,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { storeItem } from './classify-store';
import { handOverFact } from './proposal-facts';

import type { SubmittedPart } from './classify-outcomes';
import type { StoredItem } from './classify-store';
import type { ArticlePartRow } from './types';
import type {
  CheckedFact,
  CheckedValidatedTypeFact,
  ClassificationRequest,
} from '@/lib/ai-exchange';
import type { Database } from '@/lib/db';

vi.mock(import('./proposal-facts'), async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, handOverFact: vi.fn(actual.handOverFact) };
});

const HOUR_MS = 3_600_000;
// Friday 20 November 2026, 18:00 UTC; the article is of Tuesday 17 November, 15:00 Paris time.
const NOW = toEpochMs(Date.UTC(2026, 10, 20, 18));
const TUESDAY_14 = toEpochMs(Date.UTC(2026, 10, 17, 14));
const PLAYER = leaguePlayerId('p01');
const PASS_ID = '6f1c2d3e-4a5b-4c6d-8e7f-90a1b2c3d4e5';
const PENDING_ENTRY = 'courtside-heckling';
const REJECTED_ENTRY = 'locker-room-feud';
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
  suggestedTypeName: { kept: true, text: 'Crowd insults' },
  suggestedTypeDefinition: { kept: true, text: 'Spectators insult the player during a game.' },
  justification: { kept: true, text: 'No validated type covers insults from the crowd.' },
};
const entry = (eventTypeId: string): CheckedFact => ({
  kind: 'known_entry',
  eventTypeId,
  justification: { kept: false },
});
const designating = (eventId: number): CheckedValidatedTypeFact => ({
  ...FACT,
  novelty: 'known_event',
  playerEventId: String(eventId),
});
const below = (fact: CheckedValidatedTypeFact = FACT): CheckedValidatedTypeFact => ({
  ...fact,
  detectionConfidence: 40,
});
// A key of the answer, written in camel case here and in snake case by the model.
const KEY = /"[A-Za-z]+":/gu;
const asModel = (answer: object): string =>
  JSON.stringify(answer).replaceAll(KEY, (key) =>
    key.replaceAll(/[A-Z]/gu, (capital) => `_${capital.toLowerCase()}`),
  );
// A fact that a later answer of its part supersedes, with nothing left of its reason.
const SUPERSEDED = {
  outcome: 'superseded',
  notRelevantReason: null,
  matchedHistoricalEventId: null,
  description: null,
} as const;

const textRow = z.object({ text: z.string() });
const textRows = z.object({ rows: z.array(textRow) });
/** The tables of the database that hold `text` in one of their rows. */
async function tablesHolding(db: Database, text: string): Promise<readonly string[]> {
  const tables = textRows.parse(
    await db.execute(
      sql`select table_name as text from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'`,
    ),
  );
  const selects = tables.rows.map(
    ({ text: name }) =>
      sql`select ${name}::text as text from ${sql.identifier(name)} t where strpos(row_to_json(t)::text, ${text}) > 0`,
  );
  const union = sql.join(selects, sql` union `);
  const read = await db.execute(sql`${union} order by 1`);
  return textRows.parse(read).rows.map((row) => row.text);
}

// The facts are stored through storeItem, their one caller, as a pass stores them.
describe('the facts of a stored answer', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let part: ArticlePartRow;

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(NOW)));
    const database = await createTestDatabase();
    onTestFinished(database.close);
    ({ db } = database);
    await insertEventType(db);
    await insertPlayer(db);
    const { id: pressSourceId } = await insertPressSource(db);
    const { id: articleId } = await insertArticle(db, {
      pressSourceId,
      overrides: {
        retainedPublishedAt: new Date(TUESDAY_14),
        processingStatus: 'awaiting_classification',
      },
    });
    part = await insertArticlePart(db, { articleId, playerId: PLAYER });
  }, DATABASE_TEST_TIMEOUT_MS);

  /** Stores the answer that gives `facts` for the part as it stands. */
  const store = async (
    facts: readonly CheckedFact[],
    submitted: SubmittedPart = part,
  ): Promise<StoredItem> =>
    db.transaction(async (tx) =>
      storeItem(tx, {
        outcomes: [
          {
            part: submitted,
            kind: 'answered',
            facts,
            modelId: 'groq/openai/gpt-oss-120b',
            attemptNumber: 1,
          },
        ],
        validatedTypes: [{ eventTypeId: MEDIA_STORM, sheetVersion: 1 }],
        passId: PASS_ID,
      }),
    );
  /** Stores a second answer for the part, which the owner has asked to classify again. */
  async function storeAgain(facts: readonly CheckedFact[]): Promise<StoredItem> {
    const queuedAt = new Date(NOW + HOUR_MS);
    const again = { status: 'pending', queueEntryKind: 'owner_request', queuedAt } as const;
    await db
      .update(articleParts)
      .set({ ...again, cycleAttempts: 0, notRelevantReason: null })
      .where(eq(articleParts.id, part.id));
    return store(facts, { ...part, queuedAt });
  }
  const allFacts = async () =>
    db.select().from(classificationFacts).orderBy(asc(classificationFacts.id));
  const allEvents = async () => db.select().from(events).orderBy(asc(events.id));
  const partRow = async () => {
    const [row] = await db.select().from(articleParts).where(eq(articleParts.id, part.id));
    return row;
  };
  const articleState = async () => {
    const [row] = await db
      .select({ status: articles.processingStatus, reasons: articles.notRelevantReasons })
      .from(articles)
      .where(eq(articles.id, part.articleId));
    return row;
  };
  const insertEntries = async () => {
    const proposed = { status: 'proposed', origin: 'detection' } as const;
    await insertEventType(db, { id: PENDING_ENTRY, name: 'Courtside heckling', ...proposed });
    const rejected = { status: 'rejected', rejectionReason: 'not_clean' } as const;
    await insertEventType(db, { id: REJECTED_ENTRY, name: 'Locker-room feud', ...rejected });
  };

  it('[CA-DET-37] gives the event of a description that quotes the template and its mark, stores the text nowhere and does not send the article again', async () => {
    const request: ClassificationRequest = {
      instructionsVersion: '1.0',
      validatedTypes: [
        {
          id: MEDIA_STORM,
          name: 'Media storm',
          definition: 'Wide coverage of one player.',
          inclusionCriteria: 'Three outlets or more.',
          exclusionCriteria: 'The coverage of a game.',
          datingRule: 'The day of the first article.',
          knownInAdvance: false,
          genericExample: 'A player leads every sports page.',
        },
      ],
      doNotRepropose: [],
      calendarTypes: [],
      articles: [
        {
          articleId: String(part.articleId),
          title: 'A coach doubts the guard',
          excerpt: null,
          outlet: 'Harbor City Hoops Daily',
          publishedAt: '2026-11-17T14:00:00+00:00',
          publishedPrecision: 'exact',
          players: [{ playerId: PLAYER, names: ['Darian Wexley'], events: [] }],
        },
      ],
    };
    const fact = {
      eventType: MEDIA_STORM,
      detectionConfidence: 85,
      description: 'The coach said “hides in big games” of the guard.',
      novelty: 'new_fact',
      playerEventId: null,
      timingHint: null,
      context: { injuryReturn: 'unknown', gameStakes: 'unknown' },
      justification: JUSTIFICATION,
    };
    const lists = { knownEntryFacts: [], newTypeFacts: [], calendarFacts: [] };
    const players = [{ playerId: PLAYER, validatedTypeFacts: [fact], ...lists }];
    const raw = asModel({ results: [{ articleId: String(part.articleId), players }] });
    const facts = checkAnswer(raw, request, { maxDescriptionLength: 200 }).flatMap((checked) =>
      checked.kind === 'facts' ? checked.facts : [],
    );

    const stored = await store(facts);

    expect(stored.counters).toMatchObject({ eventsCreated: 1, descriptionsReplaced: 1 });
    expect(await allEvents()).toMatchObject([
      {
        description:
          'Media storm, reported by Harbor City Hoops Daily on Tuesday 17 November 2026, 15:00 Paris time',
      },
    ]);
    expect(await db.select({ mark: eventMarks.mark }).from(eventMarks)).toStrictEqual([
      { mark: 'description_to_review' },
    ]);
    // The template proves that the search reads the texts it looks through.
    const searched = ['hides in big games', 'reported by Harbor City'];
    const [quoted, template] = await Promise.all(
      searched.map(async (text) => tablesHolding(db, text)),
    );
    expect({ quoted, template }).toStrictEqual({ quoted: [], template: ['events'] });
    expect(await partRow()).toMatchObject({ status: 'classified', queuedAt: null });
  });

  it('[DET-34] links the article to the proposal of its one new-type fact, whose emitted fact names the pass', async () => {
    expect(await store([NEW_TYPE])).toMatchObject({ counters: { proposalsSubmitted: 1 } });

    expect(await articleState()).toMatchObject({ status: 'linked_to_proposal' });
    expect(
      await db.select({ kind: outboxFacts.kind, passId: outboxFacts.passId }).from(outboxFacts),
    ).toStrictEqual([{ kind: 'type_proposal_new', passId: PASS_ID }]);
  });

  it('[CL-DET-18] names "text not kept" the proposal of a suggested name without a letter or a digit, and keeps the answer', async () => {
    const nameless = { ...NEW_TYPE, suggestedTypeName: { kept: true, text: '?!' } } as const;

    expect(await store([nameless])).toMatchObject({ counters: { proposalsSubmitted: 1 } });

    const proposals = await db
      .select({ id: eventTypes.id, name: eventTypes.name })
      .from(eventTypes)
      .where(eq(eventTypes.origin, 'detection'));
    expect(proposals).toStrictEqual([{ id: 'text-not-kept', name: 'text not kept' }]);
    expect(await allFacts()).toMatchObject([
      {
        eventTypeId: 'text-not-kept',
        suggestedTypeName: null,
        suggestedTypeDefinition: 'Spectators insult the player during a game.',
        outcome: 'linked_to_proposal',
      },
    ]);
    expect(await partRow()).toMatchObject({ status: 'classified', cycleAttempts: 1 });
  });

  it('[DET-24] stores a fact below the threshold without the event that it designated, deleted during the call', async () => {
    const event = await insertDetectedEvent(db, { playerId: PLAYER });
    await db.delete(events).where(eq(events.id, event.id));

    await store([below(designating(event.id))]);

    expect(await allFacts()).toMatchObject([
      { novelty: 'known_event', designatedEventId: null, notRelevantReason: 'below_threshold' },
    ]);
    expect(await partRow()).toMatchObject({ status: 'classified' });
  });

  it('[DET-16] [DET-20] stores each fact that closes whole, with the event that it designates and its own reason', async () => {
    const event = await insertDetectedEvent(db, { playerId: PLAYER });
    const old: CheckedFact = { ...FACT, novelty: 'old_fact', timingHintOn: '2026-11-15' };
    const known = designating(event.id);

    expect(await store([below(known), old])).toMatchObject({
      counters: { factsBelowThreshold: 1, factsOld: 1, eventsCreated: 0 },
    });

    const [first, second] = await allFacts();
    const columns = {
      id: expect.any(Number) as unknown,
      classificationResultId: first?.classificationResultId,
      kind: 'validated_type',
      eventTypeId: MEDIA_STORM,
      description: DESCRIPTION,
      injuryReturn: 'no',
      gameStakes: 'unknown',
      justification: JUSTIFICATION,
      suggestedTypeName: null,
      suggestedTypeDefinition: null,
      outcome: 'not_relevant',
      matchedHistoricalEventId: null,
      supersededIntoEventId: null,
    };
    expect(first).toStrictEqual({
      ...columns,
      detectionConfidence: 40,
      novelty: 'known_event',
      designatedEventId: event.id,
      timingHintOn: null,
      notRelevantReason: 'below_threshold',
    });
    expect(second).toStrictEqual({
      ...columns,
      detectionConfidence: 85,
      novelty: 'old_fact',
      designatedEventId: null,
      timingHintOn: '2026-11-15',
      notRelevantReason: 'old_fact',
    });
  });

  it('[DET-34] [CL-DET-25] counts the occurrence that each known entry gains, and links the article to the pending one', async () => {
    await insertEntries();

    const stored = await store([entry(PENDING_ENTRY), entry(REJECTED_ENTRY), NEW_TYPE]);

    expect(stored.counters).toMatchObject({ proposalsSubmitted: 1, occurrencesAdded: 2 });
    expect(await articleState()).toStrictEqual({
      status: 'linked_to_proposal',
      reasons: ['type_rejected_or_withdrawn'],
    });
    expect(await db.$count(typeOccurrences)).toBe(3);
  });

  it('[CL-DET-03] supersedes what the earlier answer of the part left not relevant, and keeps its result, its attachment and its proposal', async () => {
    await store([below(), FACT, NEW_TYPE]);

    const again = await storeAgain([below({ ...FACT, detectionConfidence: 50 })]);

    expect(again.counters).toMatchObject({ articlesClassified: 1, factsBelowThreshold: 1 });
    const facts = await allFacts();
    expect(facts).toMatchObject([
      { ...SUPERSEDED, detectionConfidence: 40, justification: JUSTIFICATION },
      { outcome: 'attached' },
      { outcome: 'linked_to_proposal' },
      { outcome: 'not_relevant', notRelevantReason: 'below_threshold', description: DESCRIPTION },
    ]);
    const resultIds = new Set(facts.map((fact) => fact.classificationResultId));
    expect(resultIds.size).toBe(2);
    expect(await db.$count(articleAttachments)).toBe(1);
    expect(await articleState()).toStrictEqual({
      status: 'attached',
      reasons: ['below_threshold'],
    });
  });

  it('[CL-DET-03] supersedes a fact that a backtest had reported, without the event that it matched, and leaves the facts of another part', async () => {
    const request = await insertRequest(db, { playerId: PLAYER });
    const { id: originImportId } = await insertImport(db, { request });
    const recorded = await insertHistoricalEvent(db, {
      playerId: PLAYER,
      originImportId,
      overrides: { referenceDateOn: '2026-11-16' },
    });
    await insertPlayer(db, { source: 'p02' });
    const player = { articleId: part.articleId, playerId: leaguePlayerId('p02') };
    await store([below()], await insertArticlePart(db, player));
    await store([FACT]);
    const reported = { matchedHistoricalEventId: recorded.id, outcome: 'not_relevant' };
    expect(await allFacts()).toMatchObject([{ outcome: 'not_relevant' }, reported]);

    await storeAgain([]);

    expect(await allFacts()).toMatchObject([
      { outcome: 'not_relevant', notRelevantReason: 'below_threshold' },
      SUPERSEDED,
    ]);
  });

  it('[CL-DET-03] names neither as created nor as attached the event that the article already sources', async () => {
    const { createdEventIds } = await store([FACT]);
    const [eventId = 0] = createdEventIds;

    const again = await storeAgain([designating(eventId)]);

    expect(again).toMatchObject({
      createdEventIds: [],
      attachedEventIds: [],
      counters: { articlesClassified: 1, eventsCreated: 0, factsAttachedToExistingEvent: 0 },
    });
  });

  it('[DET-28] names once the existing event that two facts of an answer designate', async () => {
    const event = await insertDetectedEvent(db, { playerId: PLAYER });

    expect(await store([designating(event.id), designating(event.id)])).toMatchObject({
      createdEventIds: [],
      attachedEventIds: [event.id],
      counters: { factsAttachedToExistingEvent: 1 },
    });
  });

  it('[DET-34] throws, and stores nothing, when a fact is refused for another reason than a change of the lists', async () => {
    vi.mocked(handOverFact).mockResolvedValueOnce(
      err({ kind: 'article_status_refused', refusal: 'reason_missing' }),
    );

    await expect(store([FACT, NEW_TYPE])).rejects.toThrow(
      'A fact of a classification was not handed over: article_status_refused.',
    );
    expect(await partRow()).toStrictEqual(part);
  });
});
