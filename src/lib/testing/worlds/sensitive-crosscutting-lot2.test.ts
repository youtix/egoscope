import { and, asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { articles, createTestDatabase, pressSources, taskRuns, telegramLinks } from '@/lib/db';
import { fixedClock, installFakeClock, now, toEpochMs } from '@/lib/time';

import { insertTelegramLink } from '../factories/notifications';
import { applyScenarios, scenarios } from '../scenarios';
import { DATABASE_TEST_TIMEOUT_MS } from '../timeouts';
import {
  NEWS_COLLECTED_AT,
  noNewsCollectionForThreeDays,
  sensitiveCrosscuttingLot2,
} from './sensitive-crosscutting-lot2';

import type { Database } from '@/lib/db';

const NO_COLLECTION = 'sensitive-crosscutting-no-news-collection-for-three-days';
const RUNS_OF_ANOTHER_WORLD = 'collection-runs-with-a-failed-source';
const NAMES = [NO_COLLECTION];
const DAY_MS = 86_400_000;
const THREE_DAYS_MS = 3 * DAY_MS;
const MINUTE_MS = 60_000;
const AT = toEpochMs(Date.UTC(2026, 10, 20, 8, 15));
const PASS = '5c0d8a21-7e43-4b96-8f15-a2d9e3b60c74';

/** Every run of the task runs table, by due instant. */
const runsOf = (db: Database) => db.select().from(taskRuns).orderBy(asc(taskRuns.dueAt));

describe(
  'the world of the sensitive-crosscutting area, Lot 2',
  { timeout: DATABASE_TEST_TIMEOUT_MS },
  () => {
    let db: Database;
    let restoreClock: () => void;

    beforeEach(async () => {
      const database = await createTestDatabase();
      db = database.db;
      restoreClock = installFakeClock(fixedClock(AT));
      return async () => {
        restoreClock();
        await database.close();
      };
    }, DATABASE_TEST_TIMEOUT_MS);

    it('names its scenario under the name of the area, and registers it for the hermetic server', () => {
      expect(Object.keys(sensitiveCrosscuttingLot2)).toStrictEqual(NAMES);
      expect(scenarios.get(NO_COLLECTION)).toBe(noNewsCollectionForThreeDays);
    });

    it('[TRV-32] writes the last successful collection three days before a clock set three days later, and no run after it', async () => {
      restoreClock();
      restoreClock = installFakeClock(fixedClock(toEpochMs(NEWS_COLLECTED_AT + THREE_DAYS_MS)));

      await applyScenarios(db, [NO_COLLECTION, NO_COLLECTION]);

      // Noon US Eastern on 16 November 2026 is 17:00 UTC; the run took three minutes.
      const start = new Date(Date.UTC(2026, 10, 16, 17, 0));
      const runs = await runsOf(db);
      expect(runs).toMatchObject([
        {
          taskKey: 'news-collection',
          trigger: 'scheduled',
          result: 'succeeded',
          parentRunId: null,
          dueAt: start,
          startedAt: start,
          finishedAt: new Date(Date.UTC(2026, 10, 16, 17, 3)),
        },
      ]);
      expect(runs).toHaveLength(1);
      expect(runs[0]?.finishedAt?.getTime()).toBe(NEWS_COLLECTED_AT);
      expect(NEWS_COLLECTED_AT).toBe(start.getTime() + 3 * MINUTE_MS);
      expect(now() - NEWS_COLLECTED_AT).toBe(THREE_DAYS_MS);
    });

    it('[TRV-32] leaves the runs and the sources that other worlds write as they are, and is written whatever run another task finished then', async () => {
      const finishedAt = new Date(NEWS_COLLECTED_AT);
      const dueAt = new Date(NEWS_COLLECTED_AT - 3 * MINUTE_MS);
      await db.insert(taskRuns).values([
        // A statistics update that ended at the very instant, and a collection that ended an hour before.
        {
          taskKey: 'statistics-update',
          trigger: 'scheduled',
          result: 'succeeded',
          dueAt,
          startedAt: dueAt,
          finishedAt,
          passId: PASS,
        },
        {
          taskKey: 'news-collection',
          trigger: 'scheduled',
          result: 'succeeded',
          dueAt: new Date(dueAt.getTime() - 60 * MINUTE_MS),
          startedAt: new Date(dueAt.getTime() - 60 * MINUTE_MS),
          finishedAt: new Date(finishedAt.getTime() - 60 * MINUTE_MS),
          passId: PASS,
        },
      ]);

      await applyScenarios(db, [NO_COLLECTION]);

      const runs = await runsOf(db);
      expect(runs.map(({ taskKey, finishedAt: end }) => [taskKey, end?.getTime()])).toStrictEqual([
        ['news-collection', NEWS_COLLECTED_AT - 60 * MINUTE_MS],
        ['statistics-update', NEWS_COLLECTED_AT],
        ['news-collection', NEWS_COLLECTED_AT],
      ]);
      await expect(db.$count(pressSources)).resolves.toBe(0);
      await expect(db.$count(articles)).resolves.toBe(0);
    });

    it('[TRV-32] loses its three days when the runs of the collection world are applied beside it, which is why only a journey on a server of its own loads it', async () => {
      await applyScenarios(db, [RUNS_OF_ANOTHER_WORLD, NO_COLLECTION]);
      restoreClock();
      restoreClock = installFakeClock(fixedClock(toEpochMs(NEWS_COLLECTED_AT + THREE_DAYS_MS)));

      // The collection world writes its runs relative to the clock at the seed, 20 November 08:15 UTC: a day and an hour before it.
      const runs = await db
        .select({ finishedAt: taskRuns.finishedAt })
        .from(taskRuns)
        .where(and(eq(taskRuns.taskKey, 'news-collection'), eq(taskRuns.result, 'succeeded')))
        .orderBy(asc(taskRuns.finishedAt));
      expect(runs.map(({ finishedAt }) => finishedAt?.getTime())).toStrictEqual([
        NEWS_COLLECTED_AT,
        AT - DAY_MS,
        AT - 60 * MINUTE_MS,
      ]);
      const last = runs.at(-1)?.finishedAt?.getTime();
      expect(last).not.toBe(NEWS_COLLECTED_AT);
      // The last success is no longer three days old: the state the status journey reads is gone.
      expect(now() - (last ?? 0)).toBeLessThan(THREE_DAYS_MS);
    });

    it('tolerates the link of the Telegram chat that the installation holds and leaves it as it is', async () => {
      await insertTelegramLink(db, { overrides: { chatId: 700_000_042 } });

      await applyScenarios(db, NAMES);

      const links = await db.select().from(telegramLinks);
      expect(links).toMatchObject([{ id: 1, status: 'linked', chatId: 700_000_042 }]);
    });

    it('loads after the reference data, and writes one run and no other row of the collection', async () => {
      await expect(applyScenarios(db, NAMES)).resolves.toStrictEqual({ ok: true, value: NAMES });

      await expect(db.$count(taskRuns)).resolves.toBe(1);
      await expect(db.$count(pressSources)).resolves.toBe(0);
    });
  },
);
