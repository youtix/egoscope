import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import { articles, createTestDatabase, exposureCounts } from '@/lib/db';
import { setParam } from '@/lib/params';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertArticle,
  insertExposureCount,
  insertPlayer,
  insertPressSource,
  leaguePlayerId,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs, toIsoDate } from '@/lib/time';

import { countExposure, exposure, purgeExpiredExposure } from './exposure';

import type { Database } from '@/lib/db';
import type { OverridableKey, ParamChange } from '@/lib/params';
import type { IsoDate } from '@/lib/time';

// 9 December 2026 at 03:00 UTC: still 8 December in New York, the owner's zone below.
const NOW = toEpochMs(Date.UTC(2026, 11, 9, 3));
const ZONE = 'America/New_York';
const FIRST = leaguePlayerId('p01');
const SECOND = leaguePlayerId('p02');
// The owner's days around the default window of 30 days ending on his today, 8 December.
const TODAY = toIsoDate('2026-12-08');
const TOMORROW = toIsoDate('2026-12-09');
const FIRST_DAY_COUNTED = toIsoDate('2026-11-09');
const DAY_BEFORE_WINDOW = toIsoDate('2026-11-08');
// The example of CA-DET-36: 12 articles citing the player, collected 20 days ago.
const CITING_ARTICLES = 12;
const TWENTY_DAYS_MS = 20 * 86_400_000;
const TWENTY_DAYS_AGO = toIsoDate('2026-11-18');
// An instant two days after the clock's: 10 December in New York.
const TWO_DAYS_MS = 2 * 86_400_000;
// The purge's boundary: 90 days before the owner's today is kept, 91 days is not.
const NINETY_DAYS_AGO = toIsoDate('2026-09-09');
const NINETY_ONE_DAYS_AGO = toIsoDate('2026-09-08');

/** Saves the owner's value of a parameter over its version, in a transaction of its own. */
async function save<K extends OverridableKey>(db: Database, change: ParamChange<K>) {
  return db.transaction(async (tx) => setParam(tx, change));
}

describe('exposure', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  /** Writes the player's count of `articleCount` articles on the day `countedOn`. */
  async function count(playerId: string, countedOn: IsoDate, articleCount: number): Promise<void> {
    await insertExposureCount(db, { playerId, countedOn, overrides: { articleCount } });
  }

  /** The days of the player's counts that remain, oldest first. */
  async function daysOf(playerId: string) {
    const rows = await db
      .select({ day: exposureCounts.countedOn, articles: exposureCounts.articleCount })
      .from(exposureCounts)
      .where(eq(exposureCounts.playerId, playerId))
      .orderBy(asc(exposureCounts.countedOn));
    return rows;
  }

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(NOW)));
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
    await insertPlayer(db);
    await insertPlayer(db, { source: 'p02' });
    await save(db, { key: 'display.timeZone', value: ZONE, expectedVersion: 0 });
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[DET-57] [CL-JOU-19] sums the counts of the period ending on the owner’s today, its first day included and the day before it not', async () => {
    await count(FIRST, DAY_BEFORE_WINDOW, 100);
    await count(FIRST, FIRST_DAY_COUNTED, 3);
    await count(FIRST, toIsoDate('2026-11-25'), 5);
    await count(FIRST, TODAY, 7);
    await count(FIRST, TOMORROW, 1000);
    await count(SECOND, TODAY, 11);

    await expect(exposure(db, FIRST)).resolves.toBe(15);
    await expect(exposure(db, SECOND)).resolves.toBe(11);
  });

  it('[DET-57] [CL-JOU-19] reads the period of players.exposureWindowDays, and gives 0 for a player with no count in it', async () => {
    await count(FIRST, toIsoDate('2026-12-02'), 4);
    await count(FIRST, toIsoDate('2026-12-01'), 6);
    await save(db, { key: 'players.exposureWindowDays', value: 7, expectedVersion: 0 });

    await expect(exposure(db, FIRST)).resolves.toBe(4);
    await expect(exposure(db, SECOND)).resolves.toBe(0);
  });

  it('[DET-57] [CL-JOU-19] adds one article per player on the day, the first count of a day creating it', async () => {
    await count(FIRST, TODAY, 2);
    await db.transaction(async (tx) => countExposure(tx, [FIRST, SECOND], TODAY));
    await db.transaction(async (tx) => countExposure(tx, [SECOND], TODAY));

    await expect(daysOf(FIRST)).resolves.toStrictEqual([{ day: TODAY, articles: 3 }]);
    await expect(daysOf(SECOND)).resolves.toStrictEqual([{ day: TODAY, articles: 2 }]);
  });

  it('[DET-57] [CA-DET-36] still counts in its 30 days the 12 articles collected 20 days ago that the purge deleted', async () => {
    const { id: pressSourceId } = await insertPressSource(db);
    const collectedAt = new Date(NOW - TWENTY_DAYS_MS);
    for (let article = 0; article < CITING_ARTICLES; article += 1) {
      const { id } = await insertArticle(db, {
        pressSourceId,
        overrides: { retainedPublishedAt: collectedAt, firstCollectedAt: collectedAt },
      });
      await db.transaction(async (tx) => countExposure(tx, [FIRST], TWENTY_DAYS_AGO));
      await db.delete(articles).where(eq(articles.id, id));
    }

    await expect(exposure(db, FIRST)).resolves.toBe(CITING_ARTICLES);
  });

  it('[DET-57] [CL-JOU-19] [CL-TRV-16] purges the counts more than 90 days old in the owner’s zone, and keeps the others', async () => {
    await count(FIRST, NINETY_ONE_DAYS_AGO, 1);
    await count(SECOND, NINETY_ONE_DAYS_AGO, 2);
    await count(FIRST, NINETY_DAYS_AGO, 3);
    await count(FIRST, TODAY, 4);

    await expect(purgeExpiredExposure(db, NOW)).resolves.toBe(2);
    await expect(daysOf(FIRST)).resolves.toStrictEqual([
      { day: NINETY_DAYS_AGO, articles: 3 },
      { day: TODAY, articles: 4 },
    ]);
    await expect(daysOf(SECOND)).resolves.toStrictEqual([]);
  });

  it('[CL-JOU-19] [CL-TRV-16] counts the 90 days from the owner’s day of the instant it is given, not from the clock', async () => {
    await count(FIRST, NINETY_DAYS_AGO, 3);
    await count(FIRST, TODAY, 4);

    await expect(purgeExpiredExposure(db, toEpochMs(NOW + TWO_DAYS_MS))).resolves.toBe(1);
    await expect(daysOf(FIRST)).resolves.toStrictEqual([{ day: TODAY, articles: 4 }]);
  });

  it('[CL-JOU-19] [CL-TRV-16] keeps the counts for the largest period that the registry allows, 90 days', async () => {
    const largest = await save(db, {
      key: 'players.exposureWindowDays',
      value: 90,
      expectedVersion: 0,
    });
    const beyond = await save(db, {
      key: 'players.exposureWindowDays',
      value: 91,
      expectedVersion: 1,
    });
    await count(FIRST, toIsoDate('2026-09-10'), 5);
    await purgeExpiredExposure(db, NOW);

    expect([largest.ok, beyond.ok ? null : beyond.error.kind]).toStrictEqual([
      true,
      'out_of_bounds',
    ]);
    await expect(exposure(db, FIRST)).resolves.toBe(5);
  });
});
