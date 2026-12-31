import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  articleParts,
  articles,
  classificationFacts,
  classificationResults,
  createTestDatabase,
  eventTypes,
  serveTestDatabase,
  typeSheetVersions,
} from '@/lib/db';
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

import type { ValidationState } from './schema';
import type { Database } from '@/lib/db';
import type { RunRequest } from '@/lib/scheduler';

// The session check, the refresh of the screen and the runs asked after a commit: the same
// functions in every copy of the modules that a test loads afresh.
const harness = vi.hoisted(() => ({
  requireSession: vi.fn(),
  refresh: vi.fn(),
  requestRun: vi.fn<(db: unknown, registry: unknown, task: string) => Promise<RunRequest>>(),
}));

vi.mock(import('@/lib/auth'), async (importOriginal) => ({
  ...(await importOriginal()),
  requireSession: harness.requireSession,
}));
vi.mock(import('@/lib/detection'), async (importOriginal) => {
  const original = await importOriginal();
  return { ...original, requeueProposalArticles: vi.fn(original.requeueProposalArticles) };
});
vi.mock(import('@/lib/scheduler'), async (importOriginal) => ({
  ...(await importOriginal()),
  requestRun: harness.requestRun,
}));
vi.mock(import('next/cache'), async (importOriginal) => ({
  ...(await importOriginal()),
  refresh: harness.refresh,
}));

const NOW = toEpochMs(Date.UTC(2026, 10, 11, 10));
const ONE_DAY_MS = 86_400_000;
const PROPOSAL = 'contract-dispute';
const OTHER_PROPOSAL = 'bench-benching';
const SESSION = {
  ok: true,
  value: { id: 4, device: 'Phone', openedAt: NOW, passwordStatus: 'chosen' },
} as const;
const NOT_VALIDATED_NOW = {
  status: 'failed',
  message: 'The type could not be validated right now: try again in a few minutes.',
  errors: {},
};
const IDLE: ValidationState = { status: 'idle' };
const POINTS = [
  'public_fact',
  'yes_or_no_criteria',
  'single_type',
  'player_by_name',
  'independent_of_measured_game',
  'dating_press',
  'difficulty_given',
  'no_real_person',
];
// An article that waits for the owner's decision on its proposal, its one part classified.
const LINKED = {
  outcome: 'linked_to_proposal',
  part: 'classified',
  kind: null,
  queuedAt: null,
  attempts: 2,
  article: 'linked_to_proposal',
};
// The same article once its proposal is validated: a new cycle, triggered now (CL-DET-03, CL-DET-13).
const REQUEUED = {
  outcome: 'superseded',
  part: 'pending',
  kind: 'automatic_reclassification',
  queuedAt: new Date(NOW),
  attempts: 0,
  article: 'awaiting_classification',
};

/** The action, loaded afresh for `lot`, the active lot, over a fresh fake of the runtime cache that the wakes write. */
async function load(lot: '1' | '2') {
  vi.resetModules();
  vi.stubEnv('EGOSCOPE_LOT', lot);
  vi.stubEnv('EGOSCOPE_FAKES', 'runtime-cache');
  vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_type_validation');
  const { validateType } = await import('./actions');
  const detection = await import('@/lib/detection');
  return {
    /** Sends the checklist of the proposal with every point confirmed, at its version 1. */
    validateProposal: async () => {
      const formData = new FormData();
      for (const point of POINTS) {
        formData.set(`confirmed-${point}`, 'on');
      }
      return validateType({ typeId: PROPOSAL, expectedVersion: 1 }, IDLE, formData);
    },
    requeue: vi.mocked(detection.requeueProposalArticles),
  };
}

describe('the composition of a validation', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  // The commits of the action and the runs it asked, in order; those of the arrangement come before.
  let steps: string[];

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(NOW)));
    const database = await createTestDatabase();
    onTestFinished(database.close);
    onTestFinished(serveTestDatabase(database));
    db = database.db;
    steps = [];
    const transaction = db.transaction.bind(db);
    vi.spyOn(db, 'transaction').mockImplementation(async (...args) => {
      const result = await transaction(...args);
      steps.push('committed');
      return result;
    });
    harness.requireSession.mockReset().mockResolvedValue(SESSION);
    harness.refresh.mockReset();
    harness.requestRun.mockReset().mockImplementation(async (_db, _registry, task) => {
      steps.push(task);
      await Promise.resolve();
      return { ok: true, deferred: false };
    });
  }, DATABASE_TEST_TIMEOUT_MS);

  /** Writes the proposal `id` with one article linked to it, collected the day before. */
  async function linkedProposal(
    origin: 'detection' | 'exploration' = 'detection',
    id = PROPOSAL,
  ): Promise<void> {
    await insertEventType(db, { id, name: `Proposal ${id}`, status: 'proposed', origin });
    const { id: playerId } = await insertPlayer(db);
    const { id: pressSourceId } = await insertPressSource(db);
    const { id: articleId } = await insertArticle(db, {
      pressSourceId,
      overrides: {
        processingStatus: 'linked_to_proposal',
        retainedPublishedAt: new Date(NOW - ONE_DAY_MS),
      },
    });
    const { id: articlePartId } = await insertArticlePart(db, {
      articleId,
      playerId,
      overrides: { status: 'classified', queueEntryKind: null, queuedAt: null, cycleAttempts: 2 },
    });
    const { id: classificationResultId } = await insertClassificationResult(db, { articlePartId });
    await insertClassificationFact(db, {
      classificationResultId,
      overrides: {
        kind: 'known_entry',
        eventTypeId: id,
        detectionConfidence: null,
        description: null,
        novelty: null,
        outcome: 'linked_to_proposal',
        notRelevantReason: null,
      },
    });
    steps = [];
  }

  /** The facts that name the type `id`, each with the place of its part in the queue and the state of its article. */
  async function articlesOf(id = PROPOSAL) {
    return db
      .select({
        outcome: classificationFacts.outcome,
        part: articleParts.status,
        kind: articleParts.queueEntryKind,
        queuedAt: articleParts.queuedAt,
        attempts: articleParts.cycleAttempts,
        article: articles.processingStatus,
      })
      .from(classificationFacts)
      .innerJoin(
        classificationResults,
        eq(classificationResults.id, classificationFacts.classificationResultId),
      )
      .innerJoin(articleParts, eq(articleParts.id, classificationResults.articlePartId))
      .innerJoin(articles, eq(articles.id, articleParts.articleId))
      .where(eq(classificationFacts.eventTypeId, id));
  }

  /** The proposal's status, its row version and the number of its sheet version in force. */
  async function typeState() {
    return db
      .select({
        status: eventTypes.status,
        rowVersion: eventTypes.rowVersion,
        version: eventTypes.currentVersionNumber,
      })
      .from(eventTypes)
      .where(eq(eventTypes.id, PROPOSAL));
  }

  it.each(['detection', 'exploration'] as const)(
    '[TAX-19] [DET-36] [CL-DET-03] [CL-DET-13] puts the article linked to a proposal of origin %s back in the queue from Lot 2, as an automatic reclassification of a new cycle triggered by the validation, then asks for the recalculation alone, after the commit',
    async (origin) => {
      await linkedProposal(origin);
      const { validateProposal } = await load('2');

      await expect(validateProposal()).resolves.toStrictEqual({ status: 'succeeded' });

      expect(steps).toStrictEqual(['committed', 'recalculation']);
      await expect(typeState()).resolves.toStrictEqual([
        { status: 'validated', rowVersion: 2, version: 1 },
      ]);
      await expect(articlesOf()).resolves.toStrictEqual([REQUEUED]);
    },
  );

  it('[DET-36] leaves the linked article as it is in Lot 1, where the type alone is validated', async () => {
    await linkedProposal();
    const { validateProposal } = await load('1');

    await expect(validateProposal()).resolves.toStrictEqual({ status: 'succeeded' });

    await expect(typeState()).resolves.toMatchObject([{ status: 'validated', version: 1 }]);
    await expect(articlesOf()).resolves.toStrictEqual([LINKED]);
  });

  it('[TAX-19] [CL-BKT-25] rolls the validation back when the requeue of its articles is refused: the type stays a proposal at its version, with no sheet version, no run asked and no refresh', async () => {
    await linkedProposal();
    const { validateProposal, requeue } = await load('2');
    requeue.mockResolvedValueOnce({ ok: false, error: 'article_not_found' });

    await expect(validateProposal()).resolves.toStrictEqual(NOT_VALIDATED_NOW);

    await expect(typeState()).resolves.toStrictEqual([
      { status: 'proposed', rowVersion: 1, version: null },
    ]);
    await expect(
      db
        .select({ number: typeSheetVersions.versionNumber })
        .from(typeSheetVersions)
        .where(eq(typeSheetVersions.eventTypeId, PROPOSAL)),
    ).resolves.toStrictEqual([]);
    expect(steps).toStrictEqual([]);
    expect(harness.refresh).not.toHaveBeenCalled();
  });

  it('[DET-36] leaves the article linked to another proposal as it is', async () => {
    await linkedProposal();
    await linkedProposal('detection', OTHER_PROPOSAL);
    const { validateProposal } = await load('2');

    await expect(validateProposal()).resolves.toStrictEqual({ status: 'succeeded' });

    await expect(articlesOf()).resolves.toStrictEqual([REQUEUED]);
    await expect(articlesOf(OTHER_PROPOSAL)).resolves.toStrictEqual([LINKED]);
  });
});
