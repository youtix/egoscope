import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import { articleParts, articles, createTestDatabase } from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertArticle,
  insertArticlePart,
  insertPlayer,
  insertPressSource,
  leaguePlayerId,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { closeInactiveParts } from './classify-inactive';

import type { QueueItem } from './queue';
import type { ArticlePartRow, NewArticlePartRow } from './types';
import type { Database } from '@/lib/db';

const HOUR_MS = 3_600_000;
const NOW = toEpochMs(Date.UTC(2026, 10, 20, 18));
const COLLECTED = new Date(Date.UTC(2026, 10, 20, 18) - HOUR_MS);

const ACTIVE = leaguePlayerId('p01');
const WITHDRAWN = leaguePlayerId('p04');
const PAUSED = leaguePlayerId('p07');

/** Writes an article collected an hour ago, not yet judged, from a source of its own. */
async function article(db: Database, title: string): Promise<Readonly<{ articleId: number }>> {
  const source = await insertPressSource(db);
  const written = await insertArticle(db, {
    pressSourceId: source.id,
    overrides: {
      title,
      titleKey: title.toLowerCase(),
      retainedPublishedAt: COLLECTED,
      firstCollectedAt: COLLECTED,
    },
  });
  return { articleId: written.id };
}

/** Writes a pending part of `playerId` for the article. */
async function part(
  db: Database,
  { articleId }: Readonly<{ articleId: number }>,
  { playerId, ...overrides }: Partial<NewArticlePartRow> & Readonly<{ playerId: string }>,
): Promise<ArticlePartRow> {
  return insertArticlePart(db, { articleId, playerId, overrides });
}

/** The item of the queue that holds `parts`, all of one article. */
function itemOf(parts: readonly ArticlePartRow[]): QueueItem {
  return {
    articleId: parts[0]?.articleId ?? 0,
    partIds: parts.map(({ id }) => id),
    playerIds: parts.map(({ playerId }) => playerId),
    entryKind: 'first_classification',
    queuedAt: NOW,
    retainedPublishedAt: NOW,
    firstCollectedAt: toEpochMs(COLLECTED.getTime()),
  };
}

async function follow(
  db: Database,
  source: 'p01' | 'p04' | 'p07',
  overrides: Readonly<{ displayName: string; status?: 'paused' | 'withdrawn' }>,
): Promise<void> {
  await insertPlayer(db, { source, overrides });
}

async function partRows(db: Database): Promise<readonly ArticlePartRow[]> {
  return db.select().from(articleParts).orderBy(asc(articleParts.id));
}

async function articleRow(db: Database, id: number) {
  const [row] = await db.select().from(articles).where(eq(articles.id, id));
  return row;
}

describe('the parts of players no longer active', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    const database = await createTestDatabase();
    onTestFinished(database.close);
    onTestFinished(installFakeClock(fixedClock(NOW)));
    db = database.db;
  }, DATABASE_TEST_TIMEOUT_MS);

  async function close(parts: readonly ArticlePartRow[]): Promise<number> {
    return db.transaction(async (tx) => closeInactiveParts(tx, itemOf(parts)));
  }

  it('[CL-DET-23] closes the parts of a paused and a withdrawn player, and no other', async () => {
    const world = await article(db, 'First story');
    await follow(db, 'p01', { displayName: 'Orrin Vale' });
    await follow(db, 'p04', { displayName: 'Dario Quint', status: 'withdrawn' });
    await follow(db, 'p07', { displayName: 'Lio Marchetti', status: 'paused' });
    const active = await part(db, world, { playerId: ACTIVE, cycleAttempts: 1 });
    const withdrawn = await part(db, world, { playerId: WITHDRAWN, cycleAttempts: 2 });
    const paused = await part(db, world, {
      playerId: PAUSED,
      classificationFailedAt: COLLECTED,
    });

    await expect(close([active, withdrawn, paused])).resolves.toBe(2);

    const closed = {
      status: 'closed',
      notRelevantReason: 'no_followed_player',
      queueEntryKind: null,
      queuedAt: null,
      classificationFailedAt: null,
    };
    await expect(partRows(db)).resolves.toStrictEqual([
      active,
      { ...withdrawn, ...closed },
      { ...paused, ...closed },
    ]);
    await expect(articleRow(db, world.articleId)).resolves.toMatchObject({
      processingStatus: 'awaiting_classification',
      retentionClockStartedAt: null,
    });
  });

  it('[CL-DET-23] starts the retention clock of an article left with no part to classify at the closure, since it waited', async () => {
    const world = await article(db, 'First story');
    await follow(db, 'p07', { displayName: 'Lio Marchetti', status: 'paused' });
    const paused = await part(db, world, { playerId: PAUSED });

    await expect(close([paused])).resolves.toBe(1);

    await expect(articleRow(db, world.articleId)).resolves.toMatchObject({
      processingStatus: 'not_relevant',
      notRelevantReasons: ['no_followed_player'],
      retentionClockStartedAt: new Date(NOW),
    });
  });

  it('leaves a part that is no longer pending and a part of another article as they are, and writes nothing when none is left to close', async () => {
    const world = await article(db, 'First story');
    const other = await article(db, 'Second story');
    await follow(db, 'p01', { displayName: 'Orrin Vale' });
    await follow(db, 'p07', { displayName: 'Lio Marchetti', status: 'paused' });
    const active = await part(db, world, { playerId: ACTIVE });
    // The owner classified it since the queue was read.
    const classified = await part(db, world, {
      playerId: PAUSED,
      status: 'classified',
      queueEntryKind: null,
      queuedAt: null,
    });
    await part(db, other, { playerId: PAUSED });
    const before = await partRows(db);

    await expect(close([active, classified])).resolves.toBe(0);

    await expect(partRows(db)).resolves.toStrictEqual(before);
    // A derivation would have read this article as awaiting classification.
    await expect(articleRow(db, world.articleId)).resolves.toMatchObject({
      processingStatus: 'to_analyze',
    });
  });

  it("[CL-DET-23] locks the item's parts in ascending identifier before judging them, and no player's row", async () => {
    const world = await article(db, 'First story');
    await follow(db, 'p01', { displayName: 'Orrin Vale' });
    const active = await part(db, world, { playerId: ACTIVE });
    const statements: string[] = [];

    await db.transaction(async (tx) => {
      Object.assign(tx._.session, {
        logger: {
          logQuery: (query: string) => {
            statements.push(query);
          },
        },
      });
      await closeInactiveParts(tx, itemOf([active]));
    });

    expect(statements).toHaveLength(1);
    expect(statements[0]).toMatch(
      /order by "article_parts"."id" asc for update of "article_parts"$/u,
    );
  });

  it('rolls the closure back and throws when the status of the article cannot be written', async () => {
    const world = await article(db, 'First story');
    await follow(db, 'p07', { displayName: 'Lio Marchetti', status: 'paused' });
    const paused = await part(db, world, { playerId: PAUSED });

    await expect(
      db.transaction(async (tx) =>
        closeInactiveParts(tx, { ...itemOf([paused]), articleId: paused.articleId + 1 }),
      ),
    ).rejects.toThrow(/was not written: article_not_found/u);

    await expect(partRows(db)).resolves.toStrictEqual([paused]);
  });
});
