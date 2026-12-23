import { describe, expect, it, onTestFinished } from 'vitest';

import { createTestDatabase } from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertCollectionRun,
  insertPressSource,
  insertSourceRead,
  setOwnerParam,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { readJournalScreen } from './queries';

import type { Database } from '@/lib/db';

// Monday 9 November 2026, noon UTC: every run of these tests started before it.
const NOW = toEpochMs(Date.UTC(2026, 10, 9, 12));
const HOUR_MS = 3_600_000;
// The smallest slice that display.listPageSize allows (IHM-18).
const PAGE_SIZE = 10;

/** A database of its own, on a clock fixed at NOW. */
async function journalDatabase(): Promise<Database> {
  onTestFinished(installFakeClock(fixedClock(NOW)));
  const database = await createTestDatabase();
  onTestFinished(database.close);
  return database.db;
}

/** A collection run of `trigger` started at `startedAt`, and its identifier. */
async function runAt(
  db: Database,
  startedAt: number,
  trigger: 'scheduled' | 'on_demand' = 'scheduled',
): Promise<number> {
  const started = new Date(startedAt);
  const row = await insertCollectionRun(db, {
    overrides: { trigger, dueAt: started, startedAt: started, finishedAt: started },
  });
  return row.id;
}

/** The identifiers of the entries that the journal shows for `params`. */
async function shownRuns(db: Database, params: Record<string, string>): Promise<number[]> {
  const screen = await readJournalScreen(db, params);
  return screen.entries.map((entry) => entry.taskRunId);
}

describe('readJournalScreen', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[COL-49] [CA-COL-25] lists the runs that read the chosen source, newest first, and offers every source by outlet name', async () => {
    const db = await journalDatabase();
    const tidewater = await insertPressSource(db, {
      overrides: { outletName: 'Tidewater Tribune Sports' },
    });
    const granite = await insertPressSource(db, {
      overrides: {
        outletName: 'Granite Ridge Gazette',
        activationStatus: 'withdrawn',
        withdrawnAt: new Date(NOW - 3 * HOUR_MS),
      },
    });
    const earlier = await runAt(db, NOW - 2 * HOUR_MS);
    const later = await runAt(db, NOW - HOUR_MS);
    await insertSourceRead(db, { taskRunId: earlier, pressSourceId: granite.id });
    await insertSourceRead(db, { taskRunId: earlier, pressSourceId: tidewater.id });
    await insertSourceRead(db, { taskRunId: later, pressSourceId: tidewater.id });

    const screen = await readJournalScreen(db, { source: String(granite.id) });

    expect(screen.entries.map((entry) => entry.taskRunId)).toStrictEqual([earlier]);
    expect(screen.sources).toStrictEqual([
      { id: granite.id, outletName: 'Granite Ridge Gazette' },
      { id: tidewater.id, outletName: 'Tidewater Tribune Sports' },
    ]);
    expect(await shownRuns(db, {})).toStrictEqual([later, earlier]);
  });

  it("[COL-49] [IHM-14] keeps the runs started on the owner's days of the period, read in display.timeZone, its first instant included and the end of its last day excluded", async () => {
    const db = await journalDatabase();
    await setOwnerParam(db, 'display.timeZone', 'America/New_York');
    // Sunday 1 November 2026 in New York lasts 25 hours: it starts at 00:00 summer time,
    // 04:00 UTC, and ends at 00:00 winter time, 05:00 UTC on 2 November. In New York: 31
    // October, 23:59:59.999; 1 November, 00:00, then 23:59:59.999 an hour later than a
    // day of 24 hours would end; 2 November, 00:00.
    await runAt(db, Date.UTC(2026, 10, 1, 3, 59, 59, 999));
    const dayStart = await runAt(db, Date.UTC(2026, 10, 1, 4));
    const dayEnd = await runAt(db, Date.UTC(2026, 10, 2, 4, 59, 59, 999));
    await runAt(db, Date.UTC(2026, 10, 2, 5));

    const screen = await readJournalScreen(db, { from: '2026-11-01', to: '2026-11-01' });

    expect(screen.entries.map((entry) => entry.taskRunId)).toStrictEqual([dayEnd, dayStart]);
    // The zone in which the screen writes its instants is the one its period reads.
    expect(screen.zone).toBe('America/New_York');
  });

  it("[COL-49] leaves a period's open bound out of the filter", async () => {
    const db = await journalDatabase();
    const before = await runAt(db, Date.UTC(2026, 10, 1, 12));
    const after = await runAt(db, Date.UTC(2026, 10, 5, 12));

    expect(await shownRuns(db, { from: '2026-11-03' })).toStrictEqual([after]);
    expect(await shownRuns(db, { to: '2026-11-03' })).toStrictEqual([before]);
  });

  it('[CL-COL-07] keeps the runs of the chosen origin, or those marked with catch-up whatever their origin', async () => {
    const db = await journalDatabase();
    const source = await insertPressSource(db);
    const scheduled = await runAt(db, NOW - 3 * HOUR_MS);
    const onDemand = await runAt(db, NOW - 2 * HOUR_MS, 'on_demand');
    const caughtUp = await runAt(db, NOW - HOUR_MS, 'on_demand');
    await insertSourceRead(db, {
      taskRunId: caughtUp,
      pressSourceId: source.id,
      overrides: { catchUpReferenceAt: new Date(NOW - 6 * 24 * HOUR_MS) },
    });

    expect(await shownRuns(db, { origin: 'scheduled' })).toStrictEqual([scheduled]);
    expect(await shownRuns(db, { origin: 'on_demand' })).toStrictEqual([caughtUp, onDemand]);
    expect(await shownRuns(db, { origin: 'with_catch_up' })).toStrictEqual([caughtUp]);
    expect(await shownRuns(db, { origin: 'weekly' })).toStrictEqual([
      caughtUp,
      onDemand,
      scheduled,
    ]);
  });

  it('[COL-49] shows the later run first among runs started at one instant', async () => {
    const db = await journalDatabase();
    const first = await runAt(db, NOW - HOUR_MS);
    const second = await runAt(db, NOW - HOUR_MS);
    const older = await runAt(db, NOW - 2 * HOUR_MS);

    expect(await shownRuns(db, {})).toStrictEqual([second, first, older]);
  });

  it('[IHM-18] offers no next slice when the filtered runs fill their slices exactly', async () => {
    const db = await journalDatabase();
    await setOwnerParam(db, 'display.listPageSize', PAGE_SIZE);
    // Ten on-demand runs, one slice of them, and a scheduled run that the filter leaves out.
    await runAt(db, NOW - HOUR_MS);
    const onDemand: number[] = [];
    const ranks = Array.from({ length: PAGE_SIZE }, (_, rank) => rank);
    for (const index of ranks) {
      onDemand.push(await runAt(db, NOW - (index + 2) * HOUR_MS, 'on_demand'));
    }

    const filtered = await readJournalScreen(db, { origin: 'on_demand' });
    const whole = await readJournalScreen(db, {});

    expect(filtered.entries.map((entry) => entry.taskRunId)).toStrictEqual(onDemand);
    expect(filtered.hasNextPage).toBe(false);
    expect(whole.entries).toHaveLength(PAGE_SIZE);
    expect(whole.hasNextPage).toBe(true);
  });

  it('[IHM-18] cuts the filtered runs in slices of display.listPageSize, so that a filter loses no page', async () => {
    const db = await journalDatabase();
    await setOwnerParam(db, 'display.listPageSize', PAGE_SIZE);
    // A scheduled run before each on-demand one, eleven of each, the newest first.
    const pairs = Array.from({ length: PAGE_SIZE + 1 }, (_, index) => index);
    const onDemand: number[] = [];
    for (const index of pairs) {
      await runAt(db, NOW - (2 * index + 1) * HOUR_MS);
      onDemand.push(await runAt(db, NOW - (2 * index + 2) * HOUR_MS, 'on_demand'));
    }

    const slices = await Promise.all(
      ['1', '2', '3'].map(async (page) => readJournalScreen(db, { origin: 'on_demand', page })),
    );

    expect(
      slices.map((slice) => ({
        shown: slice.entries.map((entry) => entry.taskRunId),
        hasNextPage: slice.hasNextPage,
      })),
    ).toStrictEqual([
      { shown: onDemand.slice(0, PAGE_SIZE), hasNextPage: true },
      { shown: onDemand.slice(PAGE_SIZE), hasNextPage: false },
      { shown: [], hasNextPage: false },
    ]);
  });
});
