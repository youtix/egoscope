import { describe, expect, it, onTestFinished } from 'vitest';

import { createTestDatabase } from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertArticle,
  insertArticlePart,
  insertCollectionRun,
  insertDetectionRun,
  insertPlayer,
  insertPressSource,
  setOwnerParam,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { hubStatus } from './queries';

import type { Database } from '@/lib/db';
import type { EpochMs } from '@/lib/time';

const NOW = toEpochMs(Date.UTC(2026, 10, 24, 9, 30));
const HOUR_MS = 3_600_000;
const hoursBefore = (hours: number): EpochMs => toEpochMs(NOW - hours * HOUR_MS);
// The owner's zone before any setting: the first start's.
const DEFAULT_ZONE = 'Europe/Paris';

/** A database of its own, closed when the test ends, at a fixed instant. */
async function database(): Promise<Database> {
  onTestFinished(installFakeClock(fixedClock(NOW)));
  const opened = await createTestDatabase();
  onTestFinished(opened.close);
  return opened.db;
}

/** A run of `taskKey` that started `hoursAgo` hours before the instant of the test. */
async function runStarted(
  db: Database,
  hoursAgo: number,
  overrides: NonNullable<Parameters<typeof insertCollectionRun>[1]>['overrides'] = {},
) {
  return insertCollectionRun(db, {
    overrides: { startedAt: new Date(hoursBefore(hoursAgo)), ...overrides },
  });
}

describe(
  'the status of the collection and detection hub',
  { timeout: DATABASE_TEST_TIMEOUT_MS },
  () => {
    it('[IHM-71] [IHM-56] states nothing yet on an installation where nothing ran', async () => {
      const db = await database();

      await expect(hubStatus(db)).resolves.toStrictEqual({
        zone: DEFAULT_ZONE,
        sources: null,
        lastCollectionRun: null,
        queue: { eligible: 0, failed: 0 },
        notRelevantCount: 0,
        lastDetectionRun: null,
      });
    });

    it("[IHM-71] [CL-IHM-04] gives the owner's zone, read once, for the instants of the lines", async () => {
      const db = await database();
      await setOwnerParam(db, 'display.timeZone', 'America/New_York');

      await expect(hubStatus(db)).resolves.toMatchObject({ zone: 'America/New_York' });
    });

    it('[IHM-71] [COL-40] counts the active sources and how many of them are down or silent, leaving out the deactivated and the withdrawn', async () => {
      const db = await database();
      const sources = [
        { activationStatus: 'active', healthStatus: 'working' },
        { activationStatus: 'active', healthStatus: 'never_read' },
        { activationStatus: 'active', healthStatus: 'down' },
        { activationStatus: 'active', healthStatus: 'down' },
        { activationStatus: 'active', healthStatus: 'silent' },
        { activationStatus: 'deactivated', healthStatus: 'down' },
        { activationStatus: 'deactivated', healthStatus: 'silent' },
        { activationStatus: 'withdrawn', healthStatus: 'down', withdrawnAt: new Date(NOW) },
      ] as const;
      for (const overrides of sources) {
        await insertPressSource(db, { overrides });
      }

      await expect(hubStatus(db)).resolves.toMatchObject({
        sources: { active: 5, down: 2, silent: 1 },
      });
    });

    it('[IHM-71] [IHM-56] states no active source when every source is withdrawn or deactivated, as when none exists', async () => {
      const db = await database();
      await insertPressSource(db, {
        overrides: { activationStatus: 'withdrawn', withdrawnAt: new Date(NOW) },
      });
      await insertPressSource(db, {
        overrides: { activationStatus: 'deactivated', healthStatus: 'down' },
      });

      await expect(hubStatus(db)).resolves.toMatchObject({ sources: null });
    });

    it('[IHM-71] [COL-40] counts one active source that works, with none down or silent', async () => {
      const db = await database();
      await insertPressSource(db, { overrides: { healthStatus: 'working' } });

      await expect(hubStatus(db)).resolves.toMatchObject({
        sources: { active: 1, down: 0, silent: 0 },
      });
    });

    it('[IHM-71] [COL-48] gives the start and the result of the collection run that started last, whatever the order of the identifiers', async () => {
      const db = await database();
      await runStarted(db, 1, { result: 'failed' });
      await runStarted(db, 30, { result: 'succeeded' });
      await runStarted(db, 5, { result: 'interrupted' });

      await expect(hubStatus(db)).resolves.toMatchObject({
        lastCollectionRun: { startedAt: hoursBefore(1), result: 'failed' },
      });
    });

    it('[IHM-71] [COL-48] breaks a tie of two runs started at the same instant by the highest run identifier', async () => {
      const db = await database();
      await runStarted(db, 3, { result: 'failed' });
      await runStarted(db, 3, { result: 'interrupted' });
      await runStarted(db, 3, { result: 'succeeded' });
      await runStarted(db, 8, { result: 'interrupted' });

      await expect(hubStatus(db)).resolves.toMatchObject({
        lastCollectionRun: { startedAt: hoursBefore(3), result: 'succeeded' },
      });
    });

    it('[IHM-71] [COL-48] gives no result for a run that is still running', async () => {
      const db = await database();
      await runStarted(db, 6, { result: 'succeeded' });
      await runStarted(db, 0, { finishedAt: null, result: null });

      await expect(hubStatus(db)).resolves.toMatchObject({
        lastCollectionRun: { startedAt: hoursBefore(0), result: null },
      });
    });

    it('[IHM-71] [COL-48] ignores a run of another task, and a run that was due but has not started', async () => {
      const db = await database();
      await runStarted(db, 10, { result: 'succeeded' });
      await runStarted(db, 1, { taskKey: 'detection', result: 'failed' });
      await runStarted(db, 0, {
        trigger: 'on_demand',
        startedAt: null,
        finishedAt: null,
        result: null,
      });

      await expect(hubStatus(db)).resolves.toMatchObject({
        lastCollectionRun: { startedAt: hoursBefore(10), result: 'succeeded' },
      });
    });

    it('[IHM-71] [DET-11] counts the articles waiting for classification, each once, apart from those whose classification failed', async () => {
      const db = await database();
      const { id: pressSourceId } = await insertPressSource(db);
      const first = await insertPlayer(db, { source: 'p01' });
      const second = await insertPlayer(db, { source: 'p02' });
      // An article with a part for each of two players is one item.
      const both = await insertArticle(db, { pressSourceId });
      await insertArticlePart(db, { articleId: both.id, playerId: first.id });
      await insertArticlePart(db, { articleId: both.id, playerId: second.id });
      const alone = await insertArticle(db, { pressSourceId });
      await insertArticlePart(db, { articleId: alone.id, playerId: first.id });
      const failed = await insertArticle(db, { pressSourceId });
      await insertArticlePart(db, {
        articleId: failed.id,
        playerId: first.id,
        overrides: { classificationFailedAt: new Date(NOW) },
      });

      await expect(hubStatus(db)).resolves.toMatchObject({ queue: { eligible: 2, failed: 1 } });
    });

    it('[IHM-71] [DET-24] [CL-DET-01] counts the articles that keep a reason of not being relevant, whatever their status, and no other', async () => {
      const db = await database();
      const { id: pressSourceId } = await insertPressSource(db);
      // Attached for one player, not relevant for another: it keeps the reason.
      await insertArticle(db, {
        pressSourceId,
        overrides: { processingStatus: 'attached', notRelevantReasons: ['below_threshold'] },
      });
      // Not relevant for every part.
      await insertArticle(db, {
        pressSourceId,
        overrides: {
          processingStatus: 'not_relevant',
          notRelevantReasons: ['no_fact', 'old_fact'],
          retentionClockStartedAt: new Date(NOW),
        },
      });
      // No reason: still to analyze, and attached.
      await insertArticle(db, { pressSourceId });
      await insertArticle(db, { pressSourceId, overrides: { processingStatus: 'attached' } });

      await expect(hubStatus(db)).resolves.toMatchObject({ notRelevantCount: 2 });
    });

    it('[IHM-71] [DET-55] gives the start and the events created of the latest detection run, whatever its task', async () => {
      const db = await database();
      const older = await runStarted(db, 20, { taskKey: 'detection' });
      await insertDetectionRun(db, { taskRunId: older.id, overrides: { eventsCreated: 9 } });
      const latest = await runStarted(db, 2, { taskKey: 'classification-resume' });
      await insertDetectionRun(db, { taskRunId: latest.id, overrides: { eventsCreated: 4 } });

      await expect(hubStatus(db)).resolves.toMatchObject({
        lastDetectionRun: { startedAt: hoursBefore(2), eventsCreated: 4 },
      });
    });

    it('[IHM-71] [DET-55] breaks a tie of two detection runs started at the same instant by the later entry', async () => {
      const db = await database();
      const first = await runStarted(db, 4, { taskKey: 'detection' });
      await insertDetectionRun(db, { taskRunId: first.id, overrides: { eventsCreated: 1 } });
      const second = await runStarted(db, 4, { taskKey: 'detection' });
      await insertDetectionRun(db, { taskRunId: second.id, overrides: { eventsCreated: 7 } });

      await expect(hubStatus(db)).resolves.toMatchObject({
        lastDetectionRun: { startedAt: hoursBefore(4), eventsCreated: 7 },
      });
    });
  },
);
