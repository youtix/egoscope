import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase, serveTestDatabase } from '@/lib/db';
import { establishedMappings } from '@/lib/games';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { readsOf, settle } from './fixed-point';
import { acrossDatabases } from './fixed-point-order';
import { COVERED, LOT_1, PASSES_TIMEOUT_MS, seed } from './fixed-point-test-support';

import type { PlayerReads } from './fixed-point';
import type { Database } from '@/lib/db';
import type { StatsSourceAccess } from '@/lib/stats-source';

// The passes run the tasks as the hermetic server does, with the fakes for every call that
// leaves the application.
vi.mock(import('@/lib/stats-source'), async (importOriginal) => {
  const original = await importOriginal();
  const access = (): StatsSourceAccess => ({ ok: true, source: original.fakeStatsSource() });
  return { ...original, statsSource: vi.fn(access) };
});
vi.mock(import('@/lib/link-check'), async (importOriginal) => {
  const original = await importOriginal();
  return { ...original, linkCheck: vi.fn(() => original.fakeLinkCheck()) };
});

// An instant after every game of the fake league, and the days of two months later.
const AFTER_THE_LEAGUE = toEpochMs(Date.UTC(2027, 0, 11, 14));
const DAY_MS = 86_400_000;
const TWO_MONTHS_MS = 60 * DAY_MS;

/** A database of its own, closed with the test, which the backup of a pass reads through `getDirectDb()`. */
async function openDatabase(): Promise<Database> {
  const database = await createTestDatabase();
  onTestFinished(database.close);
  onTestFinished(serveTestDatabase(database));
  return database.db;
}

/** What the screens show after `write` on a database of its own, which its passes also reach through `getDirectDb()`. */
async function readsAfter(write: (db: Database) => Promise<void>): Promise<PlayerReads> {
  const database = await createTestDatabase();
  const stopServing = serveTestDatabase(database);
  try {
    await write(database.db);
    return await readsOf(database.db);
  } finally {
    stopServing();
    await database.close();
  }
}

/** The covered names that map a player to the source, each found by its own seed in a database of its own. */
async function mappedNames(): Promise<readonly string[]> {
  const mapped: string[] = [];
  for (const name of COVERED) {
    const { db, close } = await createTestDatabase();
    try {
      await seed(db, [name]);
      const mappings = await establishedMappings(db);
      if (mappings.size > 0) {
        mapped.push(name);
      }
    } finally {
      await close();
    }
  }
  return mapped;
}

/** Stops the clock at `AFTER_THE_LEAGUE` until the test ends, so that two databases hold the same instants. */
function stopClock() {
  const clock = fixedClock(AFTER_THE_LEAGUE);
  onTestFinished(installFakeClock(clock));
  return clock;
}

describe('several seeds as a fixed point of the tasks', { timeout: PASSES_TIMEOUT_MS }, () => {
  it('shows the same after a seed that a pass came before as after one seed of every name', async () => {
    stopClock();
    const others = COVERED.filter((name) => name !== 'profiled-player');
    const inTwo = await readsAfter(async (db) => {
      await seed(db, ['profiled-player']);
      await settle(db, LOT_1);
      await seed(db, others);
      await settle(db, LOT_1);
    });

    const atOnce = await readsAfter(async (db) => {
      await seed(db, ['profiled-player', ...others]);
      await settle(db, LOT_1);
    });

    expect(acrossDatabases(inTwo)).toStrictEqual(acrossDatabases(atOnce));
  });

  it('shows the same after a pass over every mapped player at once, and after a pass two months later', async () => {
    const clock = stopClock();
    const mapped = await mappedNames();
    // One name of each registry: a search that finds none would prove nothing.
    expect(mapped).toStrictEqual(
      expect.arrayContaining(['profiled-player', 'own-player-with-cases']),
    );
    const db = await openDatabase();
    await seed(db, mapped);
    const before = await readsOf(db);
    await settle(db, LOT_1);
    await expect(readsOf(db)).resolves.toStrictEqual(before);

    clock.advance(TWO_MONTHS_MS);
    await settle(db, LOT_1);

    await expect(readsOf(db)).resolves.toStrictEqual(before);
  });
});
