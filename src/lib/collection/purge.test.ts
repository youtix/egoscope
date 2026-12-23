import { asc } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  collectionGaps,
  collectionSourceReads,
  createTestDatabase,
  pressSourceDailyCounts,
  pressSourceDeactivations,
} from '@/lib/db';
import { setParam } from '@/lib/params';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertCollectionRun,
  insertDailyCount,
  insertDeactivation,
  insertGap,
  insertPressSource,
  insertSourceRead,
} from '@/lib/testing';
import { toEpochMs, toIsoDate } from '@/lib/time';

import { purgeExpired } from './purge';

import type { Database } from '@/lib/db';
import type { OverridableKey, ParamChange } from '@/lib/params';
import type { IsoDate } from '@/lib/time';

const DAY_MS = 86_400_000;
// 9 December 2026, 03:00 UTC: still 8 December in New York, the owner's zone below.
const NOW_MS = Date.UTC(2026, 11, 9, 3);
const NOW = toEpochMs(NOW_MS);
const NOTHING = {
  articleCount: 0,
  excerptCount: 0,
  traceCount: 0,
  sourceReadCount: 0,
  dailyCountCount: 0,
} as const;

/** The instant `days` days before the purge's instant. */
const daysAgo = (days: number): Date => new Date(NOW_MS - days * DAY_MS);

/** Saves the owner's value of a parameter over its version, in a transaction of its own. */
async function save<K extends OverridableKey>(db: Database, change: ParamChange<K>) {
  return db.transaction(async (tx) => setParam(tx, change));
}

describe('the purge of reads and counts', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let sourceId: number;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    const source = await insertPressSource(db);
    sourceId = source.id;
    await save(db, { key: 'display.timeZone', value: 'America/New_York', expectedVersion: 0 });
    return database.close;
  }, DATABASE_TEST_TIMEOUT_MS);

  async function purge() {
    return db.transaction(async (tx) => purgeExpired(tx, { now: NOW }));
  }

  /** The id of a task run of the collection written now. */
  async function newRunId(): Promise<number> {
    const run = await insertCollectionRun(db);
    return run.id;
  }

  /** A read of the source, in a run of its own, made `days` days ago. */
  async function readDaysAgo(days: number) {
    const taskRunId = await newRunId();
    await insertSourceRead(db, {
      taskRunId,
      pressSourceId: sourceId,
      overrides: { readAt: daysAgo(days) },
    });
  }

  /** How many days before the purge each stored source read was made. */
  async function readAges() {
    const rows = await db
      .select({ at: collectionSourceReads.readAt })
      .from(collectionSourceReads)
      .orderBy(asc(collectionSourceReads.readAt));
    return rows.map(({ at }) => Math.round((NOW_MS - at.getTime()) / DAY_MS)).toReversed();
  }

  async function dayCounts() {
    const rows = await db
      .select({ day: pressSourceDailyCounts.collectedOn })
      .from(pressSourceDailyCounts)
      .orderBy(asc(pressSourceDailyCounts.collectedOn));
    return rows.map(({ day }) => day);
  }

  async function countOn(collectedOn: IsoDate) {
    await insertDailyCount(db, { pressSourceId: sourceId, collectedOn });
  }

  describe('the source reads, the gaps and the daily counts', () => {
    it('[COL-50] deletes the source reads older than journal.retentionDays and keeps the others, the gaps and the deactivation periods however old', async () => {
      await readDaysAgo(91);
      await readDaysAgo(90);
      await readDaysAgo(2);
      await insertGap(db, {
        pressSourceId: sourceId,
        overrides: { gapStartAt: daysAgo(500), gapEndAt: daysAgo(499), detectedAt: daysAgo(499) },
      });
      await insertDeactivation(db, {
        pressSourceId: sourceId,
        overrides: { deactivatedAt: daysAgo(500), reactivatedAt: daysAgo(400) },
      });

      const figures = await purge();

      expect(figures).toStrictEqual({ ...NOTHING, sourceReadCount: 1 });
      expect(await readAges()).toStrictEqual([2, 90]);
      expect(await db.select().from(collectionGaps)).toHaveLength(1);
      expect(await db.select().from(pressSourceDeactivations)).toHaveLength(1);
    });

    it('[COL-50] reads the term from journal.retentionDays', async () => {
      await save(db, { key: 'journal.retentionDays', value: 30, expectedVersion: 0 });
      await readDaysAgo(31);
      await readDaysAgo(30);

      const figures = await purge();

      expect(figures.sourceReadCount).toBe(1);
      expect(await readAges()).toStrictEqual([30]);
    });

    it('[COL-50] [CL-COL-21] deletes the daily counts of more than 90 days before the owner’s today and keeps the others', async () => {
      // The owner's today is 8 December, in New York.
      await countOn(toIsoDate('2026-09-08'));
      await countOn(toIsoDate('2026-09-09'));
      await countOn(toIsoDate('2026-12-08'));

      const figures = await purge();

      expect(figures).toStrictEqual({ ...NOTHING, dailyCountCount: 1 });
      expect(await dayCounts()).toStrictEqual(['2026-09-09', '2026-12-08']);
    });

    it('[COL-50] [CL-COL-21] takes the owner’s today in display.timeZone', async () => {
      await save(db, { key: 'display.timeZone', value: 'Asia/Tokyo', expectedVersion: 1 });
      // In Tokyo it is already 9 December.
      await countOn(toIsoDate('2026-09-09'));
      await countOn(toIsoDate('2026-09-10'));

      const figures = await purge();

      expect(figures.dailyCountCount).toBe(1);
      expect(await dayCounts()).toStrictEqual(['2026-09-10']);
    });

    it('[CL-COL-21] [CL-TRV-16] keeps the daily counts for the largest period that the registry allows, 90 days', async () => {
      const largest = await save(db, {
        key: 'collection.indicatorWindowDays',
        value: 90,
        expectedVersion: 0,
      });
      const beyond = await save(db, {
        key: 'collection.indicatorWindowDays',
        value: 91,
        expectedVersion: 1,
      });
      await countOn(toIsoDate('2026-09-09'));
      await purge();

      expect([largest.ok, beyond.ok ? null : beyond.error.kind]).toStrictEqual([
        true,
        'out_of_bounds',
      ]);
      expect(await dayCounts()).toStrictEqual(['2026-09-09']);
    });
  });
});
