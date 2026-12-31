import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import { createTestDatabase, events } from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertArticle,
  insertArticlePart,
  insertClassificationFact,
  insertClassificationResult,
  insertEventSource,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertPlayer,
  insertPressSource,
  insertRequest,
  leaguePlayerId,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { notRelevant } from './article-fate';
import { reportedEvents } from './reported-events';

import type { articles, Database } from '@/lib/db';
import type { EventFactoryOptions } from '@/lib/testing';

const NOW = toEpochMs(Date.UTC(2026, 10, 8, 17, 0));
const HOUR = 3_600_000;
const P01 = leaguePlayerId('p01');
const P02 = leaguePlayerId('p02');
const STORY = 'https://news.example.com/stories/record-night';
const OTHER_STORY = 'https://news.example.com/stories/quarrel';
const REPORTED = 'already_reported_by_backtest';

describe('the events that reported facts matched', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let pressSourceId: number;
  let statements: string[];

  /** A not-relevant article collected `hoursBefore` hours ago, its columns as given. */
  const article = async (
    hoursBefore: number,
    overrides: Partial<typeof articles.$inferInsert> = {},
  ) => {
    const collected = new Date(NOW - hoursBefore * HOUR);
    const row = await insertArticle(db, {
      pressSourceId,
      overrides: {
        retainedPublishedAt: collected,
        firstCollectedAt: collected,
        processingStatus: 'not_relevant',
        notRelevantReasons: [REPORTED],
        retentionClockStartedAt: collected,
        ...overrides,
      },
    });
    return row.id;
  };

  /** A classified part of the article for the player, with one model result. */
  const answered = async (articleId: number, playerId: string) => {
    const part = await insertArticlePart(db, {
      articleId,
      playerId,
      overrides: { status: 'classified', queueEntryKind: null, queuedAt: null },
    });
    const result = await insertClassificationResult(db, { articlePartId: part.id });
    return result.id;
  };

  /** A historical event of the player, matched by the fact of the article's answer for them. */
  const reported = async (
    articleId: number,
    playerId: string,
    overrides: EventFactoryOptions['overrides'] = {},
  ) => {
    const request = await insertRequest(db, { playerId });
    const imported = await insertImport(db, { request });
    const event = await insertHistoricalEvent(db, {
      playerId,
      originImportId: imported.id,
      overrides,
    });
    await insertClassificationFact(db, {
      classificationResultId: await answered(articleId, playerId),
      overrides: { notRelevantReason: REPORTED, matchedHistoricalEventId: event.id },
    });
    return event.id;
  };

  /** A source of the event at `position`: `cleanedUrl`, published with a tracking parameter. */
  const cite = async (playerEventId: number, cleanedUrl: string, position = 1) =>
    insertEventSource(db, {
      playerEventId,
      overrides: { position, url: `${cleanedUrl}?utm_campaign=spring`, cleanedUrl },
    });

  /** The matched events of the answers of each listed article. */
  const listed = async () => {
    const page = await notRelevant(db);
    return page.items.map(({ articleId, answers }) => ({
      articleId,
      reportedEvents: answers.map(({ reportedEvent }) => reportedEvent),
    }));
  };

  /** The statements that one read of the list sends. */
  const countOfRead = async () => {
    statements.length = 0;
    await notRelevant(db);
    return statements.length;
  };

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(NOW)));
    const database = await createTestDatabase();
    onTestFinished(database.close);
    ({ db } = database);
    await insertEventType(db);
    await insertPlayer(db);
    await insertPlayer(db, { source: 'p02' });
    ({ id: pressSourceId } = await insertPressSource(db));
    statements = [];
    const logQuery = (query: string) => {
      statements.push(query);
    };
    Object.assign(db._.session, { logger: { logQuery } });
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[DET-58] gives each answer already reported by a backtest its own historical event, its stored date, description and version, and none to another answer', async () => {
    const first = await article(2);
    const second = await article(3);
    const night = await reported(first, P01, {
      description: 'A record night.',
      referenceDateOn: '2025-03-02',
      rowVersion: 3,
    });
    // An event of a known instant keeps its own day, whatever the day of the instant.
    const quarrel = await reported(second, P02, {
      description: 'A public quarrel.',
      referenceDateOn: '2025-04-05',
      referenceAt: new Date(Date.UTC(2025, 3, 6, 2, 0)),
      referenceOffsetMinutes: -240,
      referenceDatePrecision: 'exact',
    });
    await insertClassificationFact(db, { classificationResultId: await answered(second, P01) });

    await expect(listed()).resolves.toStrictEqual([
      {
        articleId: first,
        reportedEvents: [
          {
            eventId: night,
            rowVersion: 3,
            referenceDateOn: '2025-03-02',
            description: 'A record night.',
            isSourced: false,
          },
        ],
      },
      {
        articleId: second,
        reportedEvents: [
          {
            eventId: quarrel,
            rowVersion: 1,
            referenceDateOn: '2025-04-05',
            description: 'A public quarrel.',
            isSourced: false,
          },
          null,
        ],
      },
    ]);
  });

  it('[DET-58] gives no historical event once the matched one is deleted, the reason kept', async () => {
    const eventId = await reported(await article(2), P01);

    await db.delete(events).where(eq(events.id, eventId));

    const page = await notRelevant(db);
    expect(page.items[0]?.answers).toStrictEqual([
      expect.objectContaining({ reason: REPORTED, reportedEvent: null }),
    ]);
  });

  it('[DET-58] [CL-IMP-14] says that a source of the matched event has the article link, both cleaned, and no source of another event', async () => {
    const citing = await reported(await article(2, { link: `${STORY}?utm_source=feed#top` }), P01);
    const other = await reported(await article(3, { link: OTHER_STORY }), P02);
    await cite(citing, 'https://news.example.com/media-storm');
    await cite(citing, STORY, 2);
    await cite(citing, OTHER_STORY, 3);
    await cite(other, STORY);

    const [ofCiting, ofOther] = await listed();

    expect(ofCiting?.reportedEvents[0]?.isSourced).toBe(true);
    // The second article's link is a source of the first event only, not of its own.
    expect(ofOther?.reportedEvents[0]?.isSourced).toBe(false);
  });

  it('reads a page in as many statements for one article as for three', async () => {
    await reported(await article(2), P01);
    const one = await countOfRead();

    await reported(await article(3), P01);
    await reported(await article(4), P02);
    const three = await countOfRead();

    expect([one, three]).toStrictEqual([5, 5]);
  });

  it('sends no statement when no fact of the page matched an event', async () => {
    statements.length = 0;

    const ofNone = await reportedEvents(db, []);
    const ofUnmatched = await reportedEvents(db, [null, null]);

    expect(statements).toStrictEqual([]);
    expect(ofNone(null, STORY)).toBeNull();
    expect(ofUnmatched(null, STORY)).toBeNull();
  });
});
