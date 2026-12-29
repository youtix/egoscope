import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase } from '@/lib/db';
import { establishedMappings } from '@/lib/games';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { acrossDatabases, readsOf, runDueTasks, settle } from './fixed-point';
import { scenarios } from './scenarios';
import { applySeed, instanceScenarios } from './seed';
import { DATABASE_TEST_TIMEOUT_MS } from './timeouts';

import type { Database } from '@/lib/db';
import type { ScheduledTask } from '@/lib/scheduler';
import type { StatsSourceAccess } from '@/lib/stats-source';
import type { EpochMs } from '@/lib/time';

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

const LOT_1 = 1;
const KEY = '188785e9f1';
const NAMES = [...scenarios.keys(), ...instanceScenarios.keys()];
// The scenarios of Lot 2 that a pass still changes, until F-followups-coherent-seeds-lot2
// settles them: a name leaves this list with its scenario.
const LOT_2_WAITING: readonly string[] = [
  'classification-queue-with-incident',
  'detected-events-with-every-mark',
  'player-with-exposure-counts',
  'open-alert-sheet',
  'below-threshold-and-not-covered',
  'closed-sheet-with-outcome',
  'late-and-canceled-sheets',
  'validation-table',
];
// The names of Lot 1 that map a player to the source, each a fixed point of the tasks.
const MAPPED: readonly string[] = [
  'player-without-backtest',
  'profiled-player',
  'request-to-do',
  'birthday-on-next-game-day',
  'player-with-cases-of-every-status',
  'general-trend-with-history',
  'own-player-to-delete',
  'own-player-with-cases',
];
// Every other name of the registries, a new one included, which must map no player: one that
// does joins `MAPPED`, and so proves that no pass changes it.
const UNMAPPED = NAMES.filter((name) => !MAPPED.includes(name) && !LOT_2_WAITING.includes(name));
// An instant after every game of the fake league, and the days of two months later.
const AFTER_THE_LEAGUE = toEpochMs(Date.UTC(2027, 0, 11, 14));
const DAY_MS = 86_400_000;
const TWO_MONTHS_MS = 60 * DAY_MS;
// Each of these tests seeds a whole league and runs several passes over it.
const PASSES_TIMEOUT_MS = 4 * DATABASE_TEST_TIMEOUT_MS;

/** A database of its own, closed with the test. */
async function openDatabase(): Promise<Database> {
  const { db, close } = await createTestDatabase();
  onTestFinished(close);
  return db;
}

/** Applies `names` in one seed, the per-caller ones under `KEY`. */
async function seed(db: Database, names: readonly string[]): Promise<void> {
  await expect(applySeed(db, { scenarios: names, instance: KEY })).resolves.toMatchObject({
    ok: true,
  });
}

/** Stops the clock at `AFTER_THE_LEAGUE` until the test ends, so that two databases hold the same instants. */
function stopClock() {
  const clock = fixedClock(AFTER_THE_LEAGUE);
  onTestFinished(installFakeClock(clock));
  return clock;
}

describe('the seeds as a fixed point of the tasks', { timeout: PASSES_TIMEOUT_MS }, () => {
  it.each(MAPPED)('%s: a pass changes nothing that the screens show', async (name) => {
    expect(NAMES).toContain(name);
    const db = await openDatabase();
    await seed(db, [name]);
    const before = await readsOf(db);

    await settle(db, LOT_1);

    await expect(readsOf(db)).resolves.toStrictEqual(before);
  });

  it.each(UNMAPPED)('%s maps no player to the source', async (name) => {
    const db = await openDatabase();
    await seed(db, [name]);

    await expect(establishedMappings(db)).resolves.toStrictEqual(new Map());
  });

  it.each(LOT_2_WAITING)('%s waits: it maps a player whom a pass still changes', async (name) => {
    expect(NAMES).toContain(name);
    const db = await openDatabase();
    await seed(db, [name]);
    const mappings = await establishedMappings(db);
    expect(mappings.size).toBeGreaterThan(0);
    const before = await readsOf(db);

    await settle(db, LOT_1);

    await expect(readsOf(db)).resolves.not.toStrictEqual(before);
  });

  it('shows the same after a seed that a pass came before as after one seed of every name', async () => {
    stopClock();
    const others = [...MAPPED, ...UNMAPPED].filter((name) => name !== 'profiled-player');
    const inTwo = await openDatabase();
    await seed(inTwo, ['profiled-player']);
    await settle(inTwo, LOT_1);
    await seed(inTwo, others);
    await settle(inTwo, LOT_1);
    const atOnce = await openDatabase();

    await seed(atOnce, ['profiled-player', ...others]);
    await settle(atOnce, LOT_1);

    expect(acrossDatabases(await readsOf(inTwo))).toStrictEqual(
      acrossDatabases(await readsOf(atOnce)),
    );
  });

  it('shows the same after a pass over every mapped player at once, and after a pass two months later', async () => {
    const clock = stopClock();
    const db = await openDatabase();
    await seed(db, MAPPED);
    const before = await readsOf(db);
    await settle(db, LOT_1);
    await expect(readsOf(db)).resolves.toStrictEqual(before);

    clock.advance(TWO_MONTHS_MS);
    await settle(db, LOT_1);

    await expect(readsOf(db)).resolves.toStrictEqual(before);
  });
});

describe('the passes of the guard', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('fails, once it has run its most passes, on a task that is always due', async () => {
    const db = await openDatabase();
    const run = vi.fn<ScheduledTask['run']>();
    run.mockResolvedValue({ kind: 'done', result: 'succeeded' });
    const nextDueAt = vi.fn(async (_db: Database, at: EpochMs) => {
      await Promise.resolve();
      return at;
    });
    const alwaysDue: ScheduledTask = {
      key: 'link-check',
      schedules: [{ kind: 'computed', nextDueAt }],
      run,
    };

    await expect(runDueTasks(db, [alwaysDue])).rejects.toThrow('still due after 20 passes');
    expect(run).toHaveBeenCalledTimes(20);
  });
});
