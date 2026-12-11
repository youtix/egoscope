import { asc, eq, min } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  articleAttachments,
  articleParts,
  articles,
  createTestDatabase,
  events,
  eventStatusChanges,
} from '@/lib/db';
import { queue } from '@/lib/detection';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { applyScenarios } from '../scenarios';
import { DATABASE_TEST_TIMEOUT_MS } from '../timeouts';

import type { Database } from '@/lib/db';

const AT = toEpochMs(Date.UTC(2026, 10, 20, 8, 15));
const HOUR_MS = 3_600_000;
const QUEUE = 'classification-queue-with-incident';
const EVENTS = 'detected-events-with-every-mark';

/** The instant `ms` before the clock, as a column holds it. */
const ago = (ms: number): Date => new Date(AT - ms);

/** Applies the scenarios, which must all be known. */
async function load(db: Database, names: readonly string[]): Promise<void> {
  await expect(applyScenarios(db, names)).resolves.toStrictEqual({ ok: true, value: names });
}

describe(
  'the instants of the Lot 2 detection scenarios follow one another',
  { timeout: DATABASE_TEST_TIMEOUT_MS },
  () => {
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

    it('[DET-30] [CA-DET-15] dates the event of three articles at the earliest publication of its articles', async () => {
      await load(db, [EVENTS]);

      const sourced = await db
        .select({ referenceAt: events.referenceAt, earliest: min(articles.retainedPublishedAt) })
        .from(events)
        .innerJoin(articleAttachments, eq(articleAttachments.playerEventId, events.id))
        .innerJoin(articles, eq(articles.id, articleAttachments.articleId))
        .where(eq(events.description, 'Harbor City guard covered by three outlets.'))
        .groupBy(events.referenceAt);

      expect(sourced).toStrictEqual([
        { referenceAt: ago(3 * HOUR_MS), earliest: ago(3 * HOUR_MS) },
      ]);
    });

    it('[DET-43] creates the dismissed event before its dismissal, which the status change records at the same instant', async () => {
      await load(db, [EVENTS]);

      await expect(
        db
          .select({
            referenceAt: events.referenceAt,
            createdAt: events.createdAt,
            dismissedAt: events.dismissedAt,
            changedAt: eventStatusChanges.changedAt,
          })
          .from(events)
          .innerJoin(eventStatusChanges, eq(eventStatusChanges.playerEventId, events.id))
          .where(eq(events.description, 'Harbor City guard mentioned in passing.')),
      ).resolves.toStrictEqual([
        {
          referenceAt: ago(2 * HOUR_MS),
          createdAt: ago(2 * HOUR_MS),
          dismissedAt: ago(HOUR_MS),
          changedAt: ago(HOUR_MS),
        },
      ]);
    });

    it('[DET-09] [CL-DET-13] publishes and first collects each queue article before it enters the queue, and fails the failed item after it', async () => {
      await load(db, [QUEUE]);

      const { eligible, failed } = await queue(db);
      const hoursBefore = ({
        retainedPublishedAt,
        firstCollectedAt,
        queuedAt,
      }: Readonly<{ retainedPublishedAt: number; firstCollectedAt: number; queuedAt: number }>) =>
        [retainedPublishedAt, firstCollectedAt, queuedAt].map((at) => (AT - at) / HOUR_MS);
      expect([...eligible, ...failed].map((item) => hoursBefore(item))).toStrictEqual([
        [3, 2, 1],
        [4, 3, 2],
        [5, 4, 3],
        [6, 5, 4],
        [7, 6, 5],
      ]);
      expect(failed.map(({ failedAt, queuedAt }) => failedAt - queuedAt)).toStrictEqual([
        4 * HOUR_MS,
      ]);
    });

    it('[DET-09] recognizes the player in each queue article at the instant it enters the queue', async () => {
      await load(db, [QUEUE]);

      await expect(
        db
          .select({ recognizedAt: articleParts.recognizedAt, queuedAt: articleParts.queuedAt })
          .from(articleParts)
          .orderBy(asc(articleParts.queuedAt)),
      ).resolves.toStrictEqual(
        [5, 4, 3, 2, 1].map((hours) => ({
          recognizedAt: ago(hours * HOUR_MS),
          queuedAt: ago(hours * HOUR_MS),
        })),
      );
    });
  },
);
