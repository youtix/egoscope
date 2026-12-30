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

describe('players of one name across two databases', () => {
  const NAME = 'Orrin Vasko';

  it('orders them by what is kept, whatever their identifiers and stamps', () => {
    const inOneDatabase = [
      { id: 'a', position: 'guard', createdAt: 1, updatedAt: 1 },
      { id: 'b', position: 'center', createdAt: 2, updatedAt: 2 },
      { id: 'c', position: 'forward', createdAt: 3, updatedAt: 3 },
    ];
    const inTheOther = [
      { id: 'd', position: 'forward', createdAt: 4, updatedAt: 4 },
      { id: 'e', position: 'center', createdAt: 5, updatedAt: 5 },
      { id: 'f', position: 'guard', createdAt: 6, updatedAt: 6 },
    ];
    const ordered = [
      [NAME, [{ position: 'center' }, { position: 'forward' }, { position: 'guard' }]],
    ];

    expect(acrossDatabases(new Map([[NAME, inOneDatabase]]))).toStrictEqual(ordered);
    expect(acrossDatabases(new Map([[NAME, inTheOther]]))).toStrictEqual(ordered);
  });

  it('keeps both of two players who differ only by what it drops, in either order', () => {
    const one = { id: 'a', position: 'guard', createdAt: 1, updatedAt: 1 };
    const other = { id: 'b', position: 'guard', createdAt: 2, updatedAt: 2 };
    const both = [[NAME, [{ position: 'guard' }, { position: 'guard' }]]];

    expect(acrossDatabases(new Map([[NAME, [one, other]]]))).toStrictEqual(both);
    expect(acrossDatabases(new Map([[NAME, [other, one]]]))).toStrictEqual(both);
  });

  it('drops the identifiers and the stamps at any depth, and keeps the keys that only look like them', () => {
    // Each of these keys misses the pattern by one thing: its case or its place in the key.
    const alike = {
      paid: true,
      ids: 2,
      idle: false,
      IdCard: 'held',
      recreatedAt: 3,
      reupdatedAt: 4,
      createdAtDay: 'Monday',
      updatedAtDay: 'Friday',
    };
    const player = {
      id: 'a',
      createdAt: 1,
      team: { id: 7, leagueId: 1, name: 'Harbor', updatedAt: 2 },
      cases: [{ playerId: 'a', eventIds: [5, 6], createdAt: 1, verdict: 'open' }],
      ...alike,
    };

    expect(acrossDatabases(new Map([[NAME, [player]]]))).toStrictEqual([
      [NAME, [{ team: { name: 'Harbor' }, cases: [{ verdict: 'open' }], ...alike }]],
    ]);
  });
});
