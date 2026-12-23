import { render, screen } from '@testing-library/react';
import axe from 'axe-core';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { articleAttachments, articles, createTestDatabase, parameterOverrides } from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertArticle,
  insertArticleAttachment,
  insertArticlePart,
  insertClassificationFact,
  insertClassificationResult,
  insertDetectedEvent,
  insertEventType,
  insertPlayer,
  insertPressSource,
  leaguePlayerId,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { ArticleBlock } from './article-block';

import type { Database, getDb } from '@/lib/db';

// The database that `getDb()` gives the block: each test serves one of its own.
const harness = vi.hoisted(() => ({ getDb: vi.fn<typeof getDb>() }));

vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDb: harness.getDb,
}));

// A read that finds its article gone while the other still found it, as a deletion between
// the two reads would leave them: the reads of a test are the real ones unless it says so.
const vanished = vi.hoisted(() => ({ fate: false, collected: false }));

vi.mock(import('@/lib/detection'), async (importOriginal) => {
  const original = await importOriginal();
  return {
    ...original,
    articleFate: async (...args: Parameters<typeof original.articleFate>) =>
      vanished.fate ? null : original.articleFate(...args),
  };
});

vi.mock(import('@/lib/collection'), async (importOriginal) => {
  const original = await importOriginal();
  return {
    ...original,
    article: async (...args: Parameters<typeof original.article>) =>
      vanished.collected ? null : original.article(...args),
  };
});

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const NOT_FOUND = 'NEXT_HTTP_ERROR_FALLBACK;404';
const AT = toEpochMs(Date.UTC(2026, 10, 20, 8));
// 9 November 2026 (UTC): the article's instants, then the two results and the correction.
const RETAINED = new Date(Date.UTC(2026, 10, 9, 9, 0));
const COLLECTED = new Date(Date.UTC(2026, 10, 9, 11, 30));
const FIRST_RESULT = new Date(Date.UTC(2026, 10, 9, 12, 0));
const SECOND_RESULT = new Date(Date.UTC(2026, 10, 9, 13, 0));
const CORRECTED = new Date(Date.UTC(2026, 10, 9, 14, 15));
const FIRST_MODEL = 'workersAi/@cf/invented-lab/model-small';
const SECOND_MODEL = 'groq/invented-model-large';
const CLASSIFIED = { status: 'classified', queueEntryKind: null, queuedAt: null } as const;
const GUARD = leaguePlayerId('p01');
const FORWARD = leaguePlayerId('p02');

/** A database of the test's own, which the block reaches through `getDb()`, with two players and the media storm. */
async function servedDatabase(): Promise<Database> {
  onTestFinished(installFakeClock(fixedClock(AT)));
  const database = await createTestDatabase();
  onTestFinished(database.close);
  harness.getDb.mockResolvedValue({ ok: true, db: database.db });
  await insertEventType(database.db);
  await insertPlayer(database.db);
  await insertPlayer(database.db, { source: 'p02' });
  return database.db;
}

/** An article of an invented outlet, dated approximately, collected at 11:30 UTC. */
async function storedArticle(
  db: Database,
  overrides: Parameters<typeof insertArticle>[1]['overrides'] = {},
) {
  const source = await insertPressSource(db);
  return insertArticle(db, {
    pressSourceId: source.id,
    overrides: {
      title: 'Harbor City guard covered by three outlets',
      outletName: 'Harbor Ledger',
      link: 'https://news.example.test/stories/harbor-city-guard',
      retainedPublishedAt: RETAINED,
      retainedPublishedAtPrecision: 'approximate',
      firstCollectedAt: COLLECTED,
      processingStatus: 'attached',
      ...overrides,
    },
  });
}

/**
 * An article that two model results of the first player read, the second after a player
 * correction and attached to a detected event, and that the owner added the second player to.
 */
async function articleWithItsHistory(db: Database) {
  const article = await storedArticle(db);
  const part = await insertArticlePart(db, {
    articleId: article.id,
    playerId: GUARD,
    overrides: CLASSIFIED,
  });
  const first = await insertClassificationResult(db, {
    articlePartId: part.id,
    overrides: { modelId: FIRST_MODEL, classifiedAt: FIRST_RESULT },
  });
  await insertClassificationFact(db, { classificationResultId: first.id });
  const second = await insertClassificationResult(db, {
    articlePartId: part.id,
    overrides: {
      modelId: SECOND_MODEL,
      attemptNumber: 2,
      classifiedAt: SECOND_RESULT,
      playerCorrectedAt: CORRECTED,
    },
  });
  const attached = await insertClassificationFact(db, {
    classificationResultId: second.id,
    overrides: {
      detectionConfidence: 88,
      description: null,
      justification: null,
      outcome: 'attached',
      notRelevantReason: null,
    },
  });
  const event = await insertDetectedEvent(db, { playerId: GUARD });
  await insertArticleAttachment(db, {
    articleId: article.id,
    playerEventId: event.id,
    classificationFactId: attached.id,
  });
  const addedPart = await insertArticlePart(db, {
    articleId: article.id,
    playerId: FORWARD,
    overrides: { ...CLASSIFIED, recognizedBy: 'owner' },
  });
  await insertClassificationResult(db, {
    articlePartId: addedPart.id,
    overrides: {
      origin: 'user',
      userAction: 'added_player',
      instructionsVersion: null,
      modelId: null,
      attemptNumber: null,
      classifiedAt: new Date(Date.UTC(2026, 10, 9, 15, 0)),
    },
  });
  return { article, event };
}

// The number of definitions of the references card, which the fate card follows.
const REFERENCE_COUNT = 5;

describe('ArticleBlock', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  beforeEach(() => {
    vanished.fate = false;
    vanished.collected = false;
  });

  it('[DET-54] shows the references, the status, the attached event and the players of an article with its history', async () => {
    const db = await servedDatabase();
    const { article, event } = await articleWithItsHistory(db);

    const { container } = render(await ArticleBlock({ articleId: article.id }));

    const texts = screen.getAllByRole('definition').map((value) => value.textContent);
    expect(texts.slice(0, REFERENCE_COUNT)).toStrictEqual([
      'Harbor City guard covered by three outlets',
      'Harbor Ledger',
      article.link,
      'Mon 9 Nov 2026, 10:00 (Approximate)',
      'Mon 9 Nov 2026, 12:30',
    ]);
    expect(texts.slice(REFERENCE_COUNT, REFERENCE_COUNT + 2)).toStrictEqual([
      'Attached',
      `Open event ${String(event.id)}`,
    ]);
    expect(
      screen
        .getAllByRole('listitem')
        .map((item) => item.textContent)
        .slice(0, 2),
    ).toStrictEqual([`Open event ${String(event.id)}`, 'Ansel VargaFound by the prefilter']);
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[DET-53] [DET-47] shows every result in order with its provenance, the player correction included', async () => {
    const db = await servedDatabase();
    const { article } = await articleWithItsHistory(db);

    const { container } = render(await ArticleBlock({ articleId: article.id }));

    expect(
      screen.getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent),
    ).toStrictEqual(['Result 1: Ansel Varga', 'Result 2: Ansel Varga', 'Result 3: Dario Castell']);
    expect(screen.getByText(FIRST_MODEL)).toBeVisible();
    expect(screen.getByText(SECOND_MODEL)).toBeVisible();
    expect(screen.getByText('You corrected the player on Mon 9 Nov 2026, 15:15.')).toBeVisible();
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[DET-54] names the type of each fact and links the event that two of its results end in', async () => {
    const db = await servedDatabase();
    const { article, event } = await articleWithItsHistory(db);

    render(await ArticleBlock({ articleId: article.id }));

    expect(screen.getAllByText('Media storm')).toHaveLength(2);
    expect(screen.getAllByRole('link', { name: `Open event ${String(event.id)}` })).toHaveLength(2);
  });

  it('[DET-54] [IHM-56] says that an article that no detection has read has no recognized player and no result, and is attached to no event', async () => {
    const db = await servedDatabase();
    const article = await storedArticle(db, { processingStatus: 'to_analyze' });

    const { container } = render(await ArticleBlock({ articleId: article.id }));

    expect(screen.getByText('To analyze')).toBeVisible();
    expect(screen.getByText('No event is attached to this article.')).toBeVisible();
    expect(
      screen.getByText(
        'The daily detection has not read this article yet. Its players appear here once it has.',
      ),
    ).toBeVisible();
    expect(
      screen.getByText(
        'The classification has not run on this article yet. Its results appear here once it has.',
      ),
    ).toBeVisible();
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[DET-54] shows the reasons of an article that is not relevant, and the reason of its player’s part', async () => {
    const db = await servedDatabase();
    const article = await storedArticle(db, {
      processingStatus: 'not_relevant',
      notRelevantReasons: ['no_fact'],
      retentionClockStartedAt: COLLECTED,
    });
    await insertArticlePart(db, {
      articleId: article.id,
      playerId: GUARD,
      overrides: { ...CLASSIFIED, status: 'closed', notRelevantReason: 'no_followed_player' },
    });

    const { container } = render(await ArticleBlock({ articleId: article.id }));

    expect(
      screen
        .getAllByRole('definition')
        .map((value) => value.textContent)
        .slice(REFERENCE_COUNT),
    ).toStrictEqual(['Not relevant', 'No event is attached to this article.', 'No fact']);
    expect(screen.getByText('Not relevant: No followed player')).toBeVisible();
    expect(
      screen.getByText(
        'Every part of this article was closed before the classification ran on it, for the reason written with its player.',
      ),
    ).toBeVisible();
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[DET-54] [IHM-56] [CL-DET-01] says that the prefilter found no followed player in an article that has no part, and that the classification never ran on it', async () => {
    const db = await servedDatabase();
    const article = await storedArticle(db, {
      processingStatus: 'not_relevant',
      notRelevantReasons: ['no_followed_player'],
      retentionClockStartedAt: COLLECTED,
    });

    const { container } = render(await ArticleBlock({ articleId: article.id }));

    expect(screen.getByText('No followed player')).toBeVisible();
    expect(
      screen.getByText('The prefilter found no followed player in this article.'),
    ).toBeVisible();
    expect(
      screen.getByText(
        'The prefilter found no followed player in this article, so the classification never ran on it.',
      ),
    ).toBeVisible();
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[DET-54] [IHM-56] says that the classification waits for an article whose part is pending', async () => {
    const db = await servedDatabase();
    const article = await storedArticle(db, { processingStatus: 'awaiting_classification' });
    await insertArticlePart(db, { articleId: article.id, playerId: GUARD });

    render(await ArticleBlock({ articleId: article.id }));

    expect(screen.getByText('Awaiting classification')).toBeVisible();
    expect(screen.getByRole('listitem')).toHaveTextContent('Ansel VargaFound by the prefilter');
    expect(
      screen.getByText(
        'The classification is waiting for this article. Its results appear here once it has run.',
      ),
    ).toBeVisible();
  });

  it('[DET-54] shows the players in the order of their parts and the results by their instant, then their identifier, as the read gives them', async () => {
    const db = await servedDatabase();
    const article = await storedArticle(db);
    const dariosPart = await insertArticlePart(db, {
      articleId: article.id,
      playerId: FORWARD,
      overrides: CLASSIFIED,
    });
    const ansels = await insertArticlePart(db, {
      articleId: article.id,
      playerId: GUARD,
      overrides: CLASSIFIED,
    });
    const classify = async (
      articlePartId: number,
      hour: number,
      modelId: string,
    ): ReturnType<typeof insertClassificationResult> =>
      insertClassificationResult(db, {
        articlePartId,
        overrides: { modelId, classifiedAt: new Date(Date.UTC(2026, 10, 9, hour, 0)) },
      });
    await classify(ansels.id, 14, 'groq/invented-model-late');
    await classify(dariosPart.id, 13, 'groq/invented-model-tie-first');
    await classify(dariosPart.id, 13, 'groq/invented-model-tie-second');

    render(await ArticleBlock({ articleId: article.id }));

    expect(screen.getAllByRole('listitem').map((item) => item.textContent)).toStrictEqual([
      'Dario CastellFound by the prefilter',
      'Ansel VargaFound by the prefilter',
    ]);
    expect(
      screen.getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent),
    ).toStrictEqual([
      'Result 1: Dario Castell',
      'Result 2: Dario Castell',
      'Result 3: Ansel Varga',
    ]);
    expect(
      screen
        .getAllByRole('definition')
        .map((value) => value.textContent)
        .filter((text) => text.startsWith('groq/')),
    ).toStrictEqual([
      'groq/invented-model-tie-first',
      'groq/invented-model-tie-second',
      'groq/invented-model-late',
    ]);
  });

  it('[IHM-14] writes the instants in the owner’s zone, the display.timeZone setting', async () => {
    const db = await servedDatabase();
    await db
      .insert(parameterOverrides)
      .values({ parameterKey: 'display.timeZone', value: 'America/New_York' });
    const { article } = await articleWithItsHistory(db);

    render(await ArticleBlock({ articleId: article.id }));

    expect(screen.getByText('Mon 9 Nov 2026, 04:00 (Approximate)')).toBeVisible();
    expect(screen.getByText('Mon 9 Nov 2026, 06:30')).toBeVisible();
    expect(screen.getByText('You corrected the player on Mon 9 Nov 2026, 09:15.')).toBeVisible();
  });

  it('[CL-DSN-05] is a missing page for an article that never existed', async () => {
    const db = await servedDatabase();
    const { article } = await articleWithItsHistory(db);

    await expect(ArticleBlock({ articleId: article.id + 1000 })).rejects.toMatchObject({
      digest: NOT_FOUND,
    });
  });

  it('[CL-DSN-05] [COL-36] is a missing page for an article that was deleted, whose results went with it', async () => {
    const db = await servedDatabase();
    const { article } = await articleWithItsHistory(db);
    await db.delete(articleAttachments).where(eq(articleAttachments.articleId, article.id));
    await db.delete(articles).where(eq(articles.id, article.id));

    await expect(ArticleBlock({ articleId: article.id })).rejects.toMatchObject({
      digest: NOT_FOUND,
    });
  });

  it.each([
    ['the fate of the article', 'fate'],
    ['the article as the collection holds it', 'collected'],
  ] as const)(
    '[CL-DSN-05] is a missing page when %s is gone, though the other read still finds it',
    async (_read, gone) => {
      const db = await servedDatabase();
      const { article } = await articleWithItsHistory(db);
      vanished[gone] = true;

      await expect(ArticleBlock({ articleId: article.id })).rejects.toMatchObject({
        digest: NOT_FOUND,
      });
    },
  );

  it('[CL-DSN-05] cannot show an article while the database cannot be read', async () => {
    harness.getDb.mockResolvedValue({ ok: false, error: { kind: 'database-not-configured' } });

    await expect(ArticleBlock({ articleId: 1 })).rejects.toThrow(
      'The article page cannot reach the database: database-not-configured.',
    );
  });
});
