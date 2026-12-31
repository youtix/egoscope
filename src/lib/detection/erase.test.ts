import { createHash } from 'node:crypto';

import { asc, eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';
import { z } from 'zod';

import {
  articleAttachments,
  articleParts,
  articles,
  backtestRequestEvents,
  backtestRequests,
  classificationFacts,
  classificationResults,
  createTestDatabase,
  dedupTraces,
  eventCorrections,
  typeOccurrences,
} from '@/lib/db';
import { eraseEvent, setDetectedStatus } from '@/lib/events';
import { ok } from '@/lib/result';
import { eraseEventData as eraseCaseData } from '@/lib/sensitivity';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertArticle,
  insertArticleAttachment,
  insertArticlePart,
  insertClassificationFact,
  insertClassificationResult,
  insertDetectedEvent,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertPlayer,
  insertPressSource,
  insertRequest,
  leaguePlayerId,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { eraseEventData } from './erase';

import type { ArticlePartRow, NewClassificationFactRow } from './types';
import type { Database } from '@/lib/db';

/** A fact to write, known by its justification, and the event that it attaches its article to. */
type FactSpec = Readonly<{
  name: string;
  columns: Partial<NewClassificationFactRow>;
  attachedTo?: number;
}>;

/** A part to write: its player, its status, and the facts of each of its results. */
type PartSpec = Readonly<{
  playerId: string;
  status?: ArticlePartRow['status'];
  results: readonly (readonly FactSpec[])[];
}>;

// Friday 20 November 2026: the clock of every row and of every erasure.
const NOW = toEpochMs(Date.UTC(2026, 10, 20, 18, 0));
const FEUD = 'public-feud';
const PLAYER = leaguePlayerId('p01');
const SECOND = leaguePlayerId('p02');
const THIRD = leaguePlayerId('p03');
const DESCRIPTION = 'A private matter that a single outlet reported once.';

const NOT_QUEUED = { queueEntryKind: null, queuedAt: null } as const;
const PART_COLUMNS = {
  pending: {},
  classified: { ...NOT_QUEUED, status: 'classified' },
  closed: { ...NOT_QUEUED, status: 'closed', notRelevantReason: 'no_followed_player' },
} as const;

// The facts of the tests, one builder per outcome.
const attached = (name: string, attachedTo: number, designatedEventId?: number): FactSpec => ({
  name,
  columns: {
    outcome: 'attached',
    notRelevantReason: null,
    description: null,
    ...(designatedEventId !== undefined && { novelty: 'known_event', designatedEventId }),
  },
  attachedTo,
});
const superseded = (name: string, supersededIntoEventId: number | null = null): FactSpec => ({
  name,
  columns: {
    outcome: 'superseded',
    notRelevantReason: null,
    description: null,
    supersededIntoEventId,
  },
});
const below = (name: string): FactSpec => ({ name, columns: {} });
const designating = (name: string, designatedEventId: number): FactSpec => ({
  name,
  columns: { novelty: 'known_event', designatedEventId },
});
const waiting = (name: string): FactSpec => ({
  name,
  columns: { notRelevantReason: 'below_coverage_threshold' },
});
const matching = (name: string, matchedHistoricalEventId: number): FactSpec => ({
  name,
  columns: { notRelevantReason: 'already_reported_by_backtest', matchedHistoricalEventId },
});
const linked = (name: string): FactSpec => ({
  name,
  columns: {
    kind: 'known_entry',
    eventTypeId: FEUD,
    detectionConfidence: null,
    description: null,
    novelty: null,
    outcome: 'linked_to_proposal',
    notRelevantReason: null,
  },
});

const linkOf = (title: string) => `https://news.example.test/${title}`;
const digestOf = (title: string) => createHash('sha256').update(linkOf(title)).digest();

const tableName = z.object({ name: z.string() });
const tableNames = z.object({ rows: z.array(tableName) });
const tableRow = z.object({ name: z.string(), content: z.string() });
const tableRows = z.object({ rows: z.array(tableRow) });
const columnsOf = z.record(z.string(), z.unknown());

/** Writes one fact of the result `classificationResultId`, and the attachment it makes. */
async function writeFact(
  db: Database,
  ids: Readonly<{ articleId: number; classificationResultId: number }>,
  { name, columns, attachedTo }: FactSpec,
): Promise<void> {
  const fact = await insertClassificationFact(db, {
    classificationResultId: ids.classificationResultId,
    overrides: { justification: name, ...columns },
  });
  if (attachedTo !== undefined) {
    await insertArticleAttachment(db, {
      articleId: ids.articleId,
      playerEventId: attachedTo,
      classificationFactId: fact.id,
    });
  }
}

/** Writes one part of the article `articleId`, with its results and their facts. */
async function writePart(
  db: Database,
  articleId: number,
  { playerId, status = 'classified', results }: PartSpec,
): Promise<void> {
  const overrides = PART_COLUMNS[status];
  const { id: articlePartId } = await insertArticlePart(db, { articleId, playerId, overrides });
  for (const facts of results) {
    const result = await insertClassificationResult(db, { articlePartId });
    for (const fact of facts) {
      await writeFact(db, { articleId, classificationResultId: result.id }, fact);
    }
  }
}

/** Every row of every table of the application, as JSON text with the name of its table. */
async function everyRow(db: Database) {
  const listed = await db.execute(
    sql`select table_name as name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'`,
  );
  const selects = tableNames
    .parse(listed)
    .rows.map(
      ({ name }) =>
        sql`select ${name}::text as name, row_to_json(t)::text as content from ${sql.identifier(name)} t`,
    );
  const read = await db.execute(sql.join(selects, sql` union all `));
  return tableRows.parse(read).rows;
}

/** The tables with a row that names the event by its identifier or holds one of `texts`. */
async function tablesHolding(db: Database, eventId: number, texts: readonly string[]) {
  const rows = await everyRow(db);
  const holding = rows.filter(({ name, content }) => {
    const columns = Object.entries(columnsOf.parse(JSON.parse(content)));
    const isNamed = columns.some(
      ([column, value]) =>
        value === eventId &&
        (column.endsWith('event_id') || (name === 'events' && column === 'id')),
    );
    return isNamed || texts.some((text) => content.includes(text));
  });
  return [...new Set(holding.map(({ name }) => name))].toSorted((a, b) => a.localeCompare(b, 'en'));
}

describe('eraseEventData', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let pressSourceId: number;
  // The event that is erased, of the first player, and an event of the second one.
  let eventId: number;
  let otherEventId: number;

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(NOW)));
    const database = await createTestDatabase();
    onTestFinished(database.close);
    ({ db } = database);
    await insertEventType(db);
    await insertEventType(db, { id: FEUD, name: 'Public feud' });
    for (const source of ['p01', 'p02', 'p03'] as const) {
      await insertPlayer(db, { source });
    }
    ({ id: pressSourceId } = await insertPressSource(db));
    ({ id: eventId } = await insertDetectedEvent(db, {
      playerId: PLAYER,
      overrides: { description: DESCRIPTION },
    }));
    ({ id: otherEventId } = await insertDetectedEvent(db, { playerId: SECOND }));
  }, DATABASE_TEST_TIMEOUT_MS);

  /**
   * Writes the article `title` with its parts, results, facts and attachments. It is still
   * to analyze, a state that no part gives, so that a recomputed state shows.
   */
  const article = async (title: string, parts: readonly PartSpec[]) => {
    const { id: articleId } = await insertArticle(db, {
      pressSourceId,
      overrides: { title, link: linkOf(title) },
    });
    for (const part of parts) {
      await writePart(db, articleId, part);
    }
  };

  /** Writes a type occurrence that copied the reference of the article `title` (DSN-09). */
  const occurrence = async (title: string) =>
    db.insert(typeOccurrences).values({
      eventTypeId: FEUD,
      playerId: SECOND,
      articleUrl: linkOf(title),
      articleTitle: title,
      articlePublishedAt: new Date(NOW),
      articlePublicationPrecision: 'exact',
    });

  /** Writes the deduplication trace that a purge left of the link of the article `title`. */
  const trace = async (title: string) =>
    db.insert(dedupTraces).values({
      linkSha256: digestOf(title),
      firstCollectedAt: new Date(NOW),
      articleDeletedAt: new Date(NOW),
    });

  /** Erases the event as a withdrawal does: this eraser, then the event's row and its case. */
  const erase = async (id = eventId) =>
    db.transaction(async (tx) => {
      const erased = await eraseEventData(tx, id);
      const row = await eraseEvent(tx, id, { kind: 'withdrawal' });
      await eraseCaseData(tx, row.ok ? row.value.caseId : null, 'withdrawal');
      return erased;
    });

  /** What detection and collection hold: each article with its state and its parts, each fact by name, and how many results. */
  const left = async () => {
    const parts = await db
      .select({
        title: articles.title,
        playerId: articleParts.playerId,
        status: articleParts.status,
      })
      .from(articleParts)
      .innerJoin(articles, eq(articles.id, articleParts.articleId))
      .orderBy(asc(articleParts.id));
    const states = await db.select().from(articles).orderBy(asc(articles.id));
    const facts = await db.select().from(classificationFacts).orderBy(asc(classificationFacts.id));
    const attachments = await db
      .select({ title: articles.title, eventId: articleAttachments.playerEventId })
      .from(articleAttachments)
      .innerJoin(articles, eq(articles.id, articleAttachments.articleId))
      .orderBy(asc(articleAttachments.id));
    return {
      articles: states.map((row) => [row.title, row.processingStatus, ...row.notRelevantReasons]),
      parts: parts.map((part) => [part.title, part.playerId, part.status]),
      results: await db.$count(classificationResults),
      facts: facts.map(({ justification }) => justification),
      attachments: attachments.map((row) => [row.title, row.eventId]),
    };
  };

  it('[CA-COL-27] [CA-DSN-18] [DSN-34] [COL-37] erases the article attached to the event alone, whatever its other roles, with no trace of its link, and keeps the shared one for the other event', async () => {
    await article('alone', [
      { playerId: PLAYER, results: [[attached('alone-event', eventId)]] },
      { playerId: SECOND, results: [[linked('alone-proposal')]] },
      { playerId: THIRD, status: 'pending', results: [] },
    ]);
    await article('shared', [
      { playerId: PLAYER, results: [[attached('shared-event', eventId)]] },
      { playerId: SECOND, results: [[attached('shared-other', otherEventId)]] },
    ]);
    for (const title of ['alone', 'shared']) {
      await occurrence(title);
      await trace(title);
    }

    expect(await erase()).toStrictEqual(ok(undefined));

    expect(await left()).toStrictEqual({
      articles: [['shared', 'attached']],
      parts: [['shared', SECOND, 'classified']],
      results: 1,
      facts: ['shared-other'],
      attachments: [['shared', otherEventId]],
    });
    expect(
      await db.select({ title: typeOccurrences.articleTitle }).from(typeOccurrences),
    ).toStrictEqual([{ title: 'shared' }]);
    const traces = await db.select({ digest: dedupTraces.linkSha256 }).from(dedupTraces);
    expect(traces.map(({ digest }) => Buffer.from(digest))).toStrictEqual([digestOf('shared')]);
  });

  it('[DSN-34] [CL-DET-01] deletes every fact that designates the event or was superseded into it, in the part of any player, and recomputes the state of the articles it leaves', async () => {
    await article('designated', [
      {
        playerId: SECOND,
        results: [[designating('names-event', eventId)], [attached('other', otherEventId)]],
      },
    ]);
    await article('rescued', [
      { playerId: PLAYER, results: [[superseded('into-event', eventId), linked('proposal')]] },
    ]);
    await article('waiting-for-a-player', [
      { playerId: THIRD, status: 'pending', results: [[designating('third-names', eventId)]] },
    ]);
    await article('unrelated', [
      { playerId: PLAYER, results: [[below('own'), superseded('into-other', otherEventId)]] },
      { playerId: SECOND, results: [[designating('names-other', otherEventId)], []] },
    ]);

    await erase();

    expect(await left()).toStrictEqual({
      articles: [
        ['designated', 'attached'],
        ['rescued', 'linked_to_proposal'],
        ['waiting-for-a-player', 'awaiting_classification'],
        ['unrelated', 'to_analyze'],
      ],
      parts: [
        ['designated', SECOND, 'classified'],
        ['rescued', PLAYER, 'classified'],
        ['waiting-for-a-player', THIRD, 'pending'],
        ['unrelated', PLAYER, 'classified'],
        ['unrelated', SECOND, 'classified'],
      ],
      results: 5,
      facts: ['other', 'proposal', 'own', 'into-other', 'names-other'],
      attachments: [['designated', otherEventId]],
    });
  });

  it('[CL-DET-03] keeps a fact attached to another event though it designates the erased one', async () => {
    await article('two', [
      { playerId: SECOND, results: [[attached('other', otherEventId, eventId)]] },
    ]);

    await erase();

    expect(await left()).toMatchObject({ facts: ['other'], attachments: [['two', otherEventId]] });
  });

  it('[DSN-34] [CL-DET-27] clears the earlier answers of the parts that held a fact of the event and of the parts of its player on its articles, but for one that waits for its coverage threshold', async () => {
    await article('shared', [
      {
        playerId: PLAYER,
        results: [
          [below('player-below'), superseded('player-superseded')],
          [waiting('player-waiting'), attached('event', eventId)],
          [],
        ],
      },
      { playerId: SECOND, results: [[below('second-below')], [attached('other', otherEventId)]] },
    ]);
    await article('named', [
      {
        playerId: SECOND,
        results: [
          [below('named-below'), waiting('named-waiting'), attached('named-other', otherEventId)],
          [superseded('named-superseded'), designating('names-event', eventId)],
        ],
      },
      { playerId: PLAYER, results: [[below('player-elsewhere')]] },
    ]);
    // The event's player keeps answers here too, though another player's part attached it.
    await article('by-third', [
      { playerId: PLAYER, results: [[below('player-own')]] },
      { playerId: THIRD, results: [[attached('third-event', eventId)]] },
      { playerId: SECOND, results: [[attached('third-other', otherEventId)]] },
    ]);

    await erase();

    expect(await left()).toStrictEqual({
      articles: [
        ['shared', 'attached', 'below_coverage_threshold', 'below_threshold'],
        ['named', 'attached', 'below_coverage_threshold', 'below_threshold'],
        ['by-third', 'attached'],
      ],
      parts: [
        ['shared', PLAYER, 'classified'],
        ['shared', SECOND, 'classified'],
        ['named', SECOND, 'classified'],
        ['named', PLAYER, 'classified'],
        ['by-third', SECOND, 'classified'],
      ],
      results: 6,
      facts: [
        'player-waiting',
        'second-below',
        'other',
        'named-waiting',
        'named-other',
        'player-elsewhere',
        'third-other',
      ],
      attachments: [
        ['shared', otherEventId],
        ['named', otherEventId],
        ['by-third', otherEventId],
      ],
    });
  });

  it('[CL-COL-16] erases an article whose only part held a fact of the event, and keeps one with the classified or closed part of another player, its state recomputed', async () => {
    await article('only-part', [
      { playerId: PLAYER, results: [[below('earlier')], [designating('only-names', eventId)]] },
    ]);
    await article('classified-part', [
      { playerId: PLAYER, results: [[designating('first-names', eventId)]] },
      { playerId: SECOND, results: [[below('second-below')]] },
    ]);
    await article('closed-part', [
      { playerId: PLAYER, results: [[designating('second-names', eventId)]] },
      { playerId: SECOND, status: 'closed', results: [] },
    ]);
    await trace('only-part');

    await erase();

    expect(await left()).toStrictEqual({
      articles: [
        ['classified-part', 'not_relevant', 'below_threshold'],
        ['closed-part', 'not_relevant', 'no_followed_player'],
      ],
      parts: [
        ['classified-part', SECOND, 'classified'],
        ['closed-part', SECOND, 'closed'],
      ],
      results: 1,
      facts: ['second-below'],
      attachments: [],
    });
    expect(await db.$count(dedupTraces)).toBe(0);
  });

  it('[CL-COL-16] [DSN-34] erases the fact that matched a historical event, with its article once nothing else keeps it', async () => {
    const request = await insertRequest(db, { playerId: PLAYER });
    const { id: originImportId } = await insertImport(db, { request });
    const historical = await insertHistoricalEvent(db, { playerId: PLAYER, originImportId });
    await article('matched', [
      { playerId: PLAYER, results: [[matching('same-fact', historical.id)]] },
    ]);
    await article('kept', [
      { playerId: PLAYER, results: [[matching('same-fact-again', historical.id), linked('role')]] },
    ]);

    await erase(historical.id);

    expect(await left()).toStrictEqual({
      articles: [['kept', 'linked_to_proposal']],
      parts: [['kept', PLAYER, 'classified']],
      results: 1,
      facts: ['role'],
      attachments: [],
    });
  });

  /** The event with an article, a correction, and the backtest request that it triggered. */
  const eventWithHistory = async () => {
    await article('secret-title', [
      {
        playerId: PLAYER,
        results: [[below('secret-earlier')], [attached('secret-fact', eventId)]],
      },
    ]);
    await db
      .insert(eventCorrections)
      .values({ playerEventId: eventId, field: 'player', beforeValue: 'a', afterValue: 'b' });
    const request = await insertRequest(db, { playerId: PLAYER });
    await db
      .insert(backtestRequestEvents)
      .values({ backtestRequestId: request.id, playerEventId: eventId });
    return request;
  };

  it('[DET-51] erases the classification results and the correction history of a withdrawn event, while the backtest request it triggered remains', async () => {
    const request = await eventWithHistory();

    await erase();

    const nothing = { articles: [], parts: [], results: 0, facts: [], attachments: [] };
    expect(await left()).toStrictEqual(nothing);
    expect(await db.$count(eventCorrections)).toBe(0);
    expect(await db.select().from(backtestRequests)).toStrictEqual([request]);
  });

  it('[DET-51] [COL-37] erases nothing when the event is dismissed', async () => {
    await eventWithHistory();
    const keptTables = async () => {
      const rows = await everyRow(db);
      return rows.filter(({ name }) => name !== 'events' && name !== 'event_status_changes');
    };
    const before = await keptTables();

    const dismissed = await db.transaction(async (tx) =>
      setDetectedStatus(tx, eventId, {
        kind: 'dismiss',
        expectedVersion: 1,
        dismissal: { reason: 'old_fact' },
      }),
    );

    expect(dismissed).toMatchObject({
      ok: true,
      value: { event: { detectedStatus: 'dismissed' } },
    });
    expect(await keptTables()).toStrictEqual(before);
    expect(await left()).toMatchObject({
      facts: ['secret-earlier', 'secret-fact'],
      attachments: [['secret-title', eventId]],
    });
  });

  it('[DSN-34] [DET-51] leaves no row of any table that holds the identifier of the event, the link or the title of its articles or one of its texts, and writes no row', async () => {
    await eventWithHistory();
    await article('secret-mention', [
      { playerId: SECOND, results: [[designating('secret-designation', eventId)]] },
    ]);
    await occurrence('secret-title');
    await trace('secret-title');
    const texts = ['secret-', DESCRIPTION, digestOf('secret-title').toString('hex')];
    const before = await everyRow(db);
    expect(await tablesHolding(db, eventId, texts)).toStrictEqual([
      'article_attachments',
      'articles',
      'backtest_request_events',
      'classification_facts',
      'dedup_traces',
      'event_corrections',
      'events',
      'type_occurrences',
    ]);

    await erase();

    expect(await tablesHolding(db, eventId, texts)).toStrictEqual([]);
    const known = new Set(before.map(({ content }) => content));
    const after = await everyRow(db);
    expect(after.filter(({ content }) => !known.has(content))).toStrictEqual([]);
  });
});
