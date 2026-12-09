import { asc, inArray } from 'drizzle-orm';
import fc from 'fast-check';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  createTestDatabase,
  deletedPlayerEntries,
  withdrawalFingerprints,
  withdrawnEventCounter,
} from '@/lib/db';
import { DATABASE_TEST_TIMEOUT_MS } from '@/lib/testing';
import { toEpochMs } from '@/lib/time';

import { BACKUP_HOLD_MARGIN_MS, purgeExpiredFingerprints } from './ledger-purge';

import type { FingerprintPurge } from './ledger-purge';
import type { Database } from '@/lib/db';

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const NOW = toEpochMs(Date.UTC(2026, 10, 25, 3, 0));
// The default horizon: eight weekly backups kept.
const EIGHT_WEEKS = 56;
const TWELVE_WEEKS = 84;
const HORIZON_START = toEpochMs(NOW - EIGHT_WEEKS * DAY_MS);
// An entry far older than the horizon, for the tests of the register.
const OLD = toEpochMs(NOW - 100 * DAY_MS);
// The steps of the property's instants: half an hour, so that an entry lies exactly on
// the horizon's start and a backup starts exactly at an entry's instant plus the margin.
const STEP_MS = 1_800_000;
const PROPERTY_RUNS = 60;

/** The ledger's two kinds of entry, which the purge treats alike. */
const TABLES = [withdrawalFingerprints, deletedPlayerEntries] as const;

/** A register with the backups that started at `starts`. */
function register(starts: readonly number[], isInDoubt = false): FingerprintPurge['register'] {
  return { inDoubt: isInDoubt, backups: starts.map((start) => ({ startedAt: toEpochMs(start) })) };
}

describe('purgeExpiredFingerprints', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let nextByte = 0;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    nextByte = 0;
    return async () => {
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  /** Writes one fingerprint and one deleted-player entry created at each of `instants`. */
  async function insertEntries(instants: readonly number[]): Promise<void> {
    for (const table of TABLES) {
      for (const instant of instants) {
        nextByte += 1;
        await db
          .insert(table)
          .values({ fingerprint: Buffer.alloc(32, nextByte), createdAt: new Date(instant) });
      }
    }
  }

  /** The creation instants of the entries left in each table, oldest first. */
  async function remaining(): Promise<readonly (readonly number[])[]> {
    const left: number[][] = [];
    for (const table of TABLES) {
      const rows = await db.select().from(table).orderBy(asc(table.createdAt));
      left.push(rows.map(({ createdAt }) => createdAt.getTime()));
    }
    return left;
  }

  async function purge(horizonDays: number, backups: FingerprintPurge['register']) {
    await db.transaction(async (tx) =>
      purgeExpiredFingerprints(tx, { now: NOW, horizonDays, register: backups }),
    );
  }

  /** Erases the entries an earlier run of the property left, so that each starts empty. */
  async function clearEntries(): Promise<void> {
    for (const table of TABLES) {
      const rows = await db.select({ id: table.id }).from(table);
      await db.delete(table).where(
        inArray(
          table.id,
          rows.map(({ id }) => id),
        ),
      );
    }
    nextByte = 0;
  }

  it('[CL-DSN-07] [CL-JOU-24] erases a fingerprint or a deleted-player entry one millisecond older than the horizon, keeps one exactly at its start, and never touches the counter', async () => {
    await insertEntries([HORIZON_START - 1, HORIZON_START]);
    await db.insert(withdrawnEventCounter).values({ value: 3 });

    await purge(EIGHT_WEEKS, register([]));

    await expect(remaining()).resolves.toStrictEqual([[HORIZON_START], [HORIZON_START]]);
    await expect(db.select().from(withdrawnEventCounter)).resolves.toStrictEqual([
      { id: 1, value: 3 },
    ]);
  });

  it('[CL-DSN-07] keeps an entry while a stored backup started before its instant plus the margin, and erases it once the backup started exactly at that bound', async () => {
    await insertEntries([OLD]);

    await purge(EIGHT_WEEKS, register([OLD + BACKUP_HOLD_MARGIN_MS - 1]));
    await expect(remaining()).resolves.toStrictEqual([[OLD], [OLD]]);

    await purge(EIGHT_WEEKS, register([OLD + BACKUP_HOLD_MARGIN_MS]));
    await expect(remaining()).resolves.toStrictEqual([[], []]);
  });

  it('[CL-DSN-07] keeps an entry younger than the horizon although every stored backup started after its instant plus the margin', async () => {
    // A withdrawal a week ago, the first weekly backup yesterday: the horizon still runs.
    const weekOld = NOW - 7 * DAY_MS;
    await insertEntries([weekOld]);

    await purge(EIGHT_WEEKS, register([NOW - DAY_MS, weekOld + BACKUP_HOLD_MARGIN_MS]));

    await expect(remaining()).resolves.toStrictEqual([[weekOld], [weekOld]]);
  });

  it('[CL-DSN-07] keeps an entry that the earliest of several stored backups holds back', async () => {
    await insertEntries([OLD]);

    await purge(EIGHT_WEEKS, register([OLD + 10 * DAY_MS, OLD, OLD + 20 * DAY_MS]));

    await expect(remaining()).resolves.toStrictEqual([[OLD], [OLD]]);
  });

  it('[CL-DSN-07] erases nothing while the register is in doubt', async () => {
    await insertEntries([OLD]);

    await purge(EIGHT_WEEKS, register([], true));

    await expect(remaining()).resolves.toStrictEqual([[OLD], [OLD]]);
  });

  it('[CL-DSN-07] lets a raised backups.kept lengthen the life of the entries already there', async () => {
    const sixtyDaysOld = NOW - 60 * DAY_MS;
    await insertEntries([sixtyDaysOld]);

    await purge(TWELVE_WEEKS, register([]));
    await expect(remaining()).resolves.toStrictEqual([[sixtyDaysOld], [sixtyDaysOld]]);

    await purge(EIGHT_WEEKS, register([]));
    await expect(remaining()).resolves.toStrictEqual([[], []]);
  });

  it('[CL-DSN-07] [CL-TRV-04] erases exactly the entries older than the horizon that no stored backup holds back, whatever the register holds', async () => {
    // Instants on a grid of half hours around the horizon's start, so that the
    // properties meet both bounds exactly; a horizon of one to sixty days. Backups start
    // up to 18 hours after the horizon's start, so that many start after every entry
    // plus the margin, and an entry younger than the horizon is then held back by none.
    const offset = fc.integer({ min: -12, max: 12 }).map((steps) => steps * STEP_MS);
    const backupOffset = fc.integer({ min: -12, max: 36 }).map((steps) => steps * STEP_MS);
    const scenario = fc.record({
      horizonDays: fc.integer({ min: 1, max: 60 }),
      entries: fc.uniqueArray(offset, { minLength: 1, maxLength: 8 }),
      starts: fc.array(backupOffset, { maxLength: 4 }),
      inDoubt: fc.boolean(),
    });

    await fc.assert(
      fc.asyncProperty(scenario, async ({ horizonDays, entries, starts, inDoubt }) => {
        const start = NOW - horizonDays * DAY_MS;
        const instants = entries.map((each) => start + each).toSorted((a, b) => a - b);
        const backupStarts = starts.map((each) => start + each);
        const isHeldBack = (createdAt: number): boolean =>
          backupStarts.some((startedAt) => startedAt < createdAt + BACKUP_HOLD_MARGIN_MS);
        const kept = instants.filter(
          (createdAt) => inDoubt || createdAt >= start || isHeldBack(createdAt),
        );
        await clearEntries();
        await insertEntries(instants);

        await purge(horizonDays, register(backupStarts, inDoubt));

        await expect(remaining()).resolves.toStrictEqual([kept, kept]);
      }),
      { numRuns: PROPERTY_RUNS },
    );
  });
});

describe('BACKUP_HOLD_MARGIN_MS', () => {
  it('[CL-DSN-07] is one hour, the margin of the coordinator ruling', () => {
    expect(BACKUP_HOLD_MARGIN_MS).toBe(HOUR_MS);
  });
});
