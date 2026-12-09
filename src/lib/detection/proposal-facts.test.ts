import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  articles,
  classificationFacts,
  createTestDatabase,
  events,
  eventTypes,
  outboxFacts,
  typeOccurrences,
} from '@/lib/db';
import { err, ok } from '@/lib/result';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertArticle,
  insertArticlePart,
  insertCalendarType,
  insertClassificationResult,
  insertEventType,
  insertPlayer,
  insertPressSource,
  leaguePlayerId,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { deriveArticleStatus } from './article-status';
import { handOverFact } from './proposal-facts';

import type { Database } from '@/lib/db';

vi.mock(import('./article-status'), async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, deriveArticleStatus: vi.fn(actual.deriveArticleStatus) };
});

const NOW = toEpochMs(Date.UTC(2026, 10, 15, 19));
const AN_ID: unknown = expect.any(Number);
const PLAYER = leaguePlayerId('p01');
const PASS_ID = '6f1c2d3e-4a5b-4c6d-8e7f-90a1b2c3d4e5';
const PROPOSAL = 'courtside-heckling';
const REJECTED = 'locker-room-feud';
const WITHDRAWN = 'coach-criticism';
const TEXT_NOT_KEPT = 'text not kept';
const ARTICLE = {
  link: 'https://news.example.test/stories/heckled-guard',
  outletName: 'Example Courier',
  title: 'Fans heckle the guard from the front row',
  retainedPublishedAt: new Date(Date.UTC(2026, 10, 15, 9)),
  retainedPublishedAtPrecision: 'approximate',
} as const;
const NEW_TYPE = {
  kind: 'new_type',
  suggestedTypeName: 'Courtside heckling',
  suggestedTypeDefinition: 'Spectators insult the player from the seats during a game.',
  justification: 'No validated type covers insults from the crowd.',
} as const;
// The occurrence that a fact of the article gives its type, but for its justification.
const OCCURRENCE = {
  playerId: PLAYER,
  url: ARTICLE.link,
  outlet: ARTICLE.outletName,
  title: ARTICLE.title,
  publishedAt: ARTICLE.retainedPublishedAt,
  precision: ARTICLE.retainedPublishedAtPrecision,
};
// A fact of a rejected or withdrawn type, and the state it gives an article with nothing else.
const CLOSED_TYPE = { outcome: 'not_relevant', reason: 'type_rejected_or_withdrawn' } as const;
const CLOSED_ARTICLE = {
  status: 'not_relevant',
  reasons: [CLOSED_TYPE.reason],
  clock: new Date(NOW),
} as const;

describe('handOverFact', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let pressSourceId: number;

  /** Writes an article awaiting classification and a classified part of it with one result; gives both ids. */
  async function answered(): Promise<Readonly<{ articleId: number; resultId: number }>> {
    const { id: articleId } = await insertArticle(db, {
      pressSourceId,
      overrides: { ...ARTICLE, processingStatus: 'awaiting_classification' },
    });
    const part = await insertArticlePart(db, {
      articleId,
      playerId: PLAYER,
      overrides: { status: 'classified', queueEntryKind: null, queuedAt: null },
    });
    const result = await insertClassificationResult(db, { articlePartId: part.id });
    return { articleId, resultId: result.id };
  }

  const handOver = async (fact: Parameters<typeof handOverFact>[1]) =>
    db.transaction(async (tx) => handOverFact(tx, fact, { passId: PASS_ID }));

  /** The type `typeId` as detection may have written it through the taxonomy, with its occurrences. */
  async function typeOf(typeId: string) {
    const [type] = await db
      .select({
        name: eventTypes.name,
        definition: eventTypes.definition,
        noFitReason: eventTypes.noFitReason,
        status: eventTypes.status,
        origin: eventTypes.origin,
      })
      .from(eventTypes)
      .where(eq(eventTypes.id, typeId));
    const occurrences = await db
      .select({
        playerId: typeOccurrences.playerId,
        url: typeOccurrences.articleUrl,
        outlet: typeOccurrences.articleOutlet,
        title: typeOccurrences.articleTitle,
        publishedAt: typeOccurrences.articlePublishedAt,
        precision: typeOccurrences.articlePublicationPrecision,
        isOriginatingFact: typeOccurrences.isOriginatingFact,
        justification: typeOccurrences.justification,
      })
      .from(typeOccurrences)
      .where(eq(typeOccurrences.eventTypeId, typeId));
    return { ...type, occurrences };
  }

  /** What detection wrote of the result and its article: the facts, the emitted facts, the article's state, the counts of types and events. */
  async function written(classificationResultId: number, articleId: number) {
    const facts = await db
      .select({
        kind: classificationFacts.kind,
        eventTypeId: classificationFacts.eventTypeId,
        suggestedTypeName: classificationFacts.suggestedTypeName,
        suggestedTypeDefinition: classificationFacts.suggestedTypeDefinition,
        justification: classificationFacts.justification,
        outcome: classificationFacts.outcome,
        reason: classificationFacts.notRelevantReason,
      })
      .from(classificationFacts)
      .where(eq(classificationFacts.classificationResultId, classificationResultId));
    const emitted = await db
      .select({
        kind: outboxFacts.kind,
        typeId: outboxFacts.eventTypeId,
        passId: outboxFacts.passId,
      })
      .from(outboxFacts);
    const [article] = await db
      .select({
        status: articles.processingStatus,
        reasons: articles.notRelevantReasons,
        clock: articles.retentionClockStartedAt,
      })
      .from(articles)
      .where(eq(articles.id, articleId));
    const counts = { types: await db.$count(eventTypes), events: await db.$count(events) };
    return { facts, emitted, article, ...counts };
  }

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(NOW)));
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
    await insertEventType(db);
    await insertEventType(db, {
      id: PROPOSAL,
      name: 'Courtside heckling',
      status: 'proposed',
      origin: 'detection',
    });
    await insertEventType(db, {
      id: REJECTED,
      name: 'Locker-room feud',
      status: 'rejected',
      origin: 'exploration',
      rejectionReason: 'not_clean',
    });
    await insertEventType(db, {
      id: WITHDRAWN,
      name: 'Coach criticism',
      status: 'withdrawn',
      withdrawalReasonKind: 'entered',
      withdrawalReason: 'It overlapped the media storm.',
    });
    await insertPlayer(db);
    ({ id: pressSourceId } = await insertPressSource(db));
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[DET-34] [CA-DET-18] [DET-35] [CL-DET-19] [TEL-14] sends a new-type fact to the taxonomy as a new proposal, links the article to it and emits one new-proposal fact, creating no event and no validated type', async () => {
    const { articleId, resultId } = await answered();
    const before = await db.$count(eventTypes);

    const handed = await handOver({ ...NEW_TYPE, classificationResultId: resultId });

    const typeId = handed.ok ? handed.value.eventTypeId : '';
    expect(handed).toStrictEqual(
      ok({
        factId: AN_ID,
        eventTypeId: typeId,
        proposalsSubmitted: 1,
        occurrencesAdded: 0,
        articleStatus: 'linked_to_proposal',
      }),
    );
    await expect(typeOf(typeId)).resolves.toStrictEqual({
      name: NEW_TYPE.suggestedTypeName,
      definition: NEW_TYPE.suggestedTypeDefinition,
      noFitReason: NEW_TYPE.justification,
      status: 'proposed',
      origin: 'detection',
      occurrences: [
        { ...OCCURRENCE, isOriginatingFact: true, justification: NEW_TYPE.justification },
      ],
    });
    await expect(written(resultId, articleId)).resolves.toStrictEqual({
      facts: [{ ...NEW_TYPE, eventTypeId: typeId, outcome: 'linked_to_proposal', reason: null }],
      emitted: [{ kind: 'type_proposal_new', typeId, passId: PASS_ID }],
      article: { status: 'linked_to_proposal', reasons: [], clock: null },
      types: before + 1,
      events: 0,
    });
  });

  it('[CL-DET-18] gives the taxonomy « text not kept » for each text that the checks replaced, and stores the fact with those texts empty', async () => {
    const { articleId, resultId } = await answered();

    const handed = await handOver({
      kind: 'new_type',
      classificationResultId: resultId,
      suggestedTypeName: null,
      suggestedTypeDefinition: null,
      justification: null,
    });

    const typeId = handed.ok ? handed.value.eventTypeId : '';
    await expect(typeOf(typeId)).resolves.toMatchObject({
      name: TEXT_NOT_KEPT,
      definition: TEXT_NOT_KEPT,
      noFitReason: TEXT_NOT_KEPT,
      occurrences: [{ isOriginatingFact: true, justification: TEXT_NOT_KEPT }],
    });
    await expect(written(resultId, articleId)).resolves.toMatchObject({
      facts: [{ suggestedTypeName: null, suggestedTypeDefinition: null, justification: null }],
    });
  });

  it.each([
    {
      entry: PROPOSAL,
      justification: 'The crowd insulted him again.',
      kept: 'The crowd insulted him again.',
      fact: { outcome: 'linked_to_proposal', reason: null },
      article: { status: 'linked_to_proposal', reasons: [], clock: null },
    },
    {
      entry: REJECTED,
      justification: 'A teammate shoved him in the locker room.',
      kept: 'A teammate shoved him in the locker room.',
      fact: CLOSED_TYPE,
      article: CLOSED_ARTICLE,
    },
    {
      entry: WITHDRAWN,
      justification: null,
      kept: TEXT_NOT_KEPT,
      fact: CLOSED_TYPE,
      article: CLOSED_ARTICLE,
    },
  ] as const)(
    '[CA-DET-38] [CA-TEL-18] [DET-34] [TEL-14] adds a known-entry fact naming $entry as an occurrence with its justification, creating no proposal and emitting no fact',
    async ({ entry, justification, kept, fact, article }) => {
      const { articleId, resultId } = await answered();
      const before = await db.$count(eventTypes);

      const handed = await handOver({
        kind: 'known_entry',
        classificationResultId: resultId,
        eventTypeId: entry,
        justification,
      });

      expect(handed).toStrictEqual(
        ok({
          factId: AN_ID,
          eventTypeId: entry,
          proposalsSubmitted: 0,
          occurrencesAdded: 1,
          articleStatus: article.status,
        }),
      );
      await expect(typeOf(entry)).resolves.toMatchObject({
        occurrences: [{ ...OCCURRENCE, isOriginatingFact: false, justification: kept }],
      });
      await expect(written(resultId, articleId)).resolves.toStrictEqual({
        facts: [
          {
            kind: 'known_entry',
            eventTypeId: entry,
            suggestedTypeName: null,
            suggestedTypeDefinition: null,
            justification,
            ...fact,
          },
        ],
        emitted: [],
        article,
        types: before,
        events: 0,
      });
    },
  );

  it('[DET-34] [CL-TAX-21] [CL-DET-22] refuses an entry that is validated or derived from the calendar, and a proposal without a name, before writing anything', async () => {
    await insertCalendarType(db);
    const { articleId, resultId } = await answered();
    const before = await written(resultId, articleId);
    const entry = (eventTypeId: string) =>
      ({
        kind: 'known_entry',
        classificationResultId: resultId,
        eventTypeId,
        justification: null,
      }) as const;

    await expect(handOver(entry('media-storm'))).resolves.toStrictEqual(
      err({ kind: 'not_an_entry', status: 'validated' }),
    );
    await expect(handOver(entry('birthday'))).resolves.toStrictEqual(
      err({ kind: 'handled_by_calendar' }),
    );
    await expect(
      handOver({ ...NEW_TYPE, classificationResultId: resultId, suggestedTypeName: ' ' }),
    ).resolves.toStrictEqual(err({ kind: 'invalid_fields', fields: { name: 'required' } }));
    await expect(written(resultId, articleId)).resolves.toStrictEqual(before);
    await expect(db.$count(typeOccurrences)).resolves.toBe(0);
  });

  it('[COL-35] gives back the refusal of the article state as a value, and throws for a result that does not exist', async () => {
    const { resultId } = await answered();
    vi.mocked(deriveArticleStatus).mockResolvedValueOnce(err('article_not_found'));

    await expect(
      handOver({ ...NEW_TYPE, classificationResultId: resultId }),
    ).resolves.toStrictEqual(err({ kind: 'article_status_refused', refusal: 'article_not_found' }));
    await expect(handOver({ ...NEW_TYPE, classificationResultId: resultId + 1 })).rejects.toThrow(
      `No classification result has the id ${String(resultId + 1)}.`,
    );
  });
});

// The detection sources, which the check of DET-35 reads.
const SOURCES = readdirSync(import.meta.dirname)
  .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'))
  .map((file) => readFileSync(path.join(import.meta.dirname, file), 'utf8'));
const IMPORT = /^import \{([^}]*)\} from '([^']+)';$/gmu;
// What detection may call of the taxonomy: its proposal and occurrence operations, which
// write no type, sheet or version, and its reads (TAX-18, D-12).
const NOT_WRITING_A_TYPE = new Set([
  'addOccurrence',
  'receiveDetectionProposal',
  'eraseOccurrencesOf',
  'proposalArticleReferences',
  'doNotReproposeList',
  'handledByCalendarList',
  'validatedSheets',
  'resolveTypeId',
  'resolveTypeIds',
  'getType',
]);
// The taxonomy's tables, which only the taxonomy writes (D-12).
const TAXONOMY_TABLES = new Set(
  ['taxonomy.ts', 'taxonomy-sheets.ts'].flatMap((file) => {
    const schema = readFileSync(path.join(import.meta.dirname, '..', 'db', 'schema', file), 'utf8');
    return [...schema.matchAll(/^export const (\w+) = pgTable\(/gmu)].map((match) => match[1]);
  }),
);

/** The names that the detection sources import as values from `specifier`. */
function valuesFrom(specifier: string): readonly string[] {
  return SOURCES.flatMap((source) => [...source.matchAll(IMPORT)])
    .filter((match) => match[2] === specifier)
    .flatMap((match) => (match[1] ?? '').split(','))
    .map((name) => name.trim())
    .filter((name) => name !== '' && !name.startsWith('type '));
}

describe('the imports of detection', () => {
  it('[DET-35] [D-12] calls only the proposal and occurrence operations of the taxonomy and its reads, and reaches none of its tables', () => {
    const taxonomy = valuesFrom('@/lib/taxonomy');

    expect(taxonomy).toContain('receiveDetectionProposal');
    expect(taxonomy.filter((name) => !NOT_WRITING_A_TYPE.has(name))).toStrictEqual([]);
    expect(TAXONOMY_TABLES).toContain('eventTypes');
    expect(valuesFrom('@/lib/db').filter((name) => TAXONOMY_TABLES.has(name))).toStrictEqual([]);
    expect(SOURCES.filter((source) => source.includes("from '@/lib/taxonomy/"))).toStrictEqual([]);
  });
});
