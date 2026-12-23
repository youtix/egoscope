import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, expectTypeOf, it, onTestFinished, vi } from 'vitest';

import {
  articleAttachments,
  articles,
  classificationFacts,
  createTestDatabase,
  followedPlayers,
  pressSources,
} from '@/lib/db';
import { articleFate } from '@/lib/detection';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { insertPlayer } from '../factories/players';
import { DATABASE_TEST_TIMEOUT_MS } from '../timeouts';
import { ownArticleFate } from './own-article-fate';

import type { JsonValue } from '../instance-scenario';
import type { OwnArticleFate } from './own-article-fate';
import type { Database } from '@/lib/db';

const AT = toEpochMs(Date.UTC(2026, 10, 20, 8));
// The keys of two instances, as two tests would have them.
const A = '3f0c2b9e71';
const B = 'a6d1e8c402';
// An identifier that the database generates, whatever its value.
const AN_ID: unknown = expect.any(Number);
const A_UUID: unknown = expect.any(String);

describe('ownArticleFate', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    const restoreClock = installFakeClock(fixedClock(AT));
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  it('answers a value that JSON writes as it is', () => {
    expectTypeOf<OwnArticleFate>().toExtend<JsonValue>();
    expectTypeOf(ownArticleFate.write).returns.resolves.toEqualTypeOf<OwnArticleFate>();
  });

  it('[DET-54] answers the article, its two paused players, its event and its two models', async () => {
    const written = await ownArticleFate.write(db, A);

    expect(written).toStrictEqual({
      article: {
        id: AN_ID,
        title: 'Harbor City guard covered by the press 3f0c2b9e71',
        outlet: 'Harbor Ledger 3f0c2b9e71',
        link: 'https://news.example.test/stories/own-article-fate-3f0c2b9e71',
      },
      players: {
        recognized: { id: A_UUID, name: 'Corvin Ashdale 3f0c2b9e71' },
        added: { id: A_UUID, name: 'Dorian Wexley 3f0c2b9e71' },
      },
      event: { id: AN_ID },
      models: {
        first: 'workersAi/@cf/invented-lab/model-small',
        second: 'groq/invented-model-large',
      },
    });
    await expect(
      db
        .select({ name: followedPlayers.displayName, status: followedPlayers.status })
        .from(followedPlayers)
        .orderBy(asc(followedPlayers.displayName)),
    ).resolves.toStrictEqual([
      { name: 'Corvin Ashdale 3f0c2b9e71', status: 'paused' },
      { name: 'Dorian Wexley 3f0c2b9e71', status: 'paused' },
    ]);
    await expect(
      db.select({ outlet: pressSources.outletName }).from(pressSources),
    ).resolves.toStrictEqual([{ outlet: 'Harbor Ledger 3f0c2b9e71' }]);
  });

  it('[DET-54] [DET-53] [DET-47] writes the article dated approximately, with its three results in order and the event that one attached it to', async () => {
    const written = await ownArticleFate.write(db, A);

    const fate = await articleFate(db, written.article.id);
    expect(fate).toMatchObject({
      articleId: written.article.id,
      processingStatus: 'attached',
      notRelevantReasons: [],
      players: [
        { playerId: written.players.recognized.id, recognizedBy: 'prefilter' },
        { playerId: written.players.added.id, recognizedBy: 'owner' },
      ],
      attachedEventIds: [written.event.id],
    });
    expect(
      fate?.results.map(
        ({ playerId, origin, modelId, instructionsVersion, playerCorrectedAt }) => ({
          playerId,
          origin,
          modelId,
          instructionsVersion,
          corrected: playerCorrectedAt !== null,
        }),
      ),
    ).toStrictEqual([
      {
        playerId: written.players.recognized.id,
        origin: 'model',
        modelId: written.models.first,
        instructionsVersion: 'classification-v1',
        corrected: false,
      },
      {
        playerId: written.players.recognized.id,
        origin: 'model',
        modelId: written.models.second,
        instructionsVersion: 'classification-v3',
        corrected: true,
      },
      {
        playerId: written.players.added.id,
        origin: 'user',
        modelId: null,
        instructionsVersion: null,
        corrected: false,
      },
    ]);
    expect(fate?.results.map(({ facts }) => facts.map(({ outcome }) => outcome))).toStrictEqual([
      ['not_relevant'],
      ['attached'],
      ['superseded'],
    ]);
  });

  it('[DET-54] stores the approximate date of the article, its attachment and the fact superseded into the event', async () => {
    const written = await ownArticleFate.write(db, A);

    await expect(
      db
        .select({
          precision: articles.retainedPublishedAtPrecision,
          retained: articles.retainedPublishedAt,
          collected: articles.firstCollectedAt,
        })
        .from(articles)
        .where(eq(articles.id, written.article.id)),
    ).resolves.toStrictEqual([
      {
        precision: 'approximate',
        retained: new Date(Date.UTC(2026, 10, 9, 9, 0)),
        collected: new Date(Date.UTC(2026, 10, 9, 11, 30)),
      },
    ]);
    await expect(
      db
        .select({ eventId: articleAttachments.playerEventId })
        .from(articleAttachments)
        .where(eq(articleAttachments.articleId, written.article.id)),
    ).resolves.toStrictEqual([{ eventId: written.event.id }]);
    await expect(
      db
        .select({ into: classificationFacts.supersededIntoEventId })
        .from(classificationFacts)
        .where(eq(classificationFacts.outcome, 'superseded')),
    ).resolves.toStrictEqual([{ into: written.event.id }]);
  });

  it('says whether the instance of a key exists: after its write, and only for its key', async () => {
    await expect(ownArticleFate.exists(db, A)).resolves.toBe(false);

    await ownArticleFate.write(db, A);

    await expect(ownArticleFate.exists(db, A)).resolves.toBe(true);
    await expect(ownArticleFate.exists(db, B)).resolves.toBe(false);
  });

  it('takes no place among the active players, and a second key writes a second article of its own', async () => {
    await insertPlayer(db);

    const first = await ownArticleFate.write(db, A);
    const second = await ownArticleFate.write(db, B);

    expect(second.article.id).not.toBe(first.article.id);
    await expect(
      db.select().from(followedPlayers).where(eq(followedPlayers.status, 'active')),
    ).resolves.toHaveLength(1);
    await expect(db.select().from(followedPlayers)).resolves.toHaveLength(5);
  });
});

describe('the instants of ownArticleFate', () => {
  it.each([
    ['not read', 'not an instant'],
    ['a date without a time', '2026-11-09'],
  ] as const)(
    'refuses to load when an instant of its table is %s, which is a bug of the instance',
    async (_reading, text) => {
      vi.resetModules();
      onTestFinished(() => {
        vi.doUnmock('@/lib/time');
        vi.resetModules();
      });
      vi.doMock(import('@/lib/time'), async (importOriginal) => {
        const original = await importOriginal();
        return { ...original, parseTimestamp: () => original.parseTimestamp(text) };
      });

      await expect(import('./own-article-fate')).rejects.toThrow(
        'The article-fate instance holds an instant that is not one: 2026-11-09T09:00:00Z.',
      );
    },
  );
});
