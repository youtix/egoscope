import { describe, expect, it, onTestFinished } from 'vitest';

import { createTestDatabase } from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertCollectionRun,
  insertDetectedEvent,
  insertDetectionRun,
  insertEventType,
  insertUnmappedPlayer,
  setOwnerParam,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { readDetectionJournal } from './queries';

import type { Database } from '@/lib/db';

// 20 November 2026, 08:00 UTC, after every instant of the tests.
const NOW = toEpochMs(Date.UTC(2026, 10, 20, 8));
// The owner's day 17 November 2026 in Paris, the zone by default: from 23:00 UTC on the
// 16th, included, to 23:00 UTC on the 17th, excluded.
const DAY = '2026-11-17';
const DAY_START = Date.UTC(2026, 10, 16, 23);
const DAY_END = Date.UTC(2026, 10, 17, 23);
// The same day in New York: from 05:00 UTC on the 17th to 05:00 UTC on the 18th.
const NEW_YORK_START = Date.UTC(2026, 10, 17, 5);
const LAST_MS = 1;
const MINUTE_MS = 60_000;
// The smallest page that `display.listPageSize` allows.
const PAGE_SIZE = 10;

/** A database of its own for the test, on a clock stopped at NOW, both put back when it ends. */
async function openDatabase(): Promise<Database> {
  onTestFinished(installFakeClock(fixedClock(NOW)));
  const database = await createTestDatabase();
  onTestFinished(database.close);
  return database.db;
}

/** Writes a run of the detection started at `at`, with an entry whose articles received are `received`; gives the entry's run id. */
async function runAt(db: Database, at: number, received: number): Promise<number> {
  const run = await insertCollectionRun(db, {
    overrides: { taskKey: 'detection', dueAt: new Date(at), startedAt: new Date(at) },
  });
  await insertDetectionRun(db, { taskRunId: run.id, overrides: { articlesReceived: received } });
  return run.id;
}

/** The articles received of each entry of the screen, which name the runs of a test. */
const receivedOf = (screen: Awaited<ReturnType<typeof readDetectionJournal>>) =>
  screen.entries.map((entry) => entry.counters.articlesReceived);

/** Four runs, around both ends of the day: one each side of its start, one each side of its end. */
async function runsAroundTheDay(db: Database): Promise<void> {
  await runAt(db, DAY_START - LAST_MS, 1);
  await runAt(db, DAY_START, 2);
  await runAt(db, DAY_END - LAST_MS, 3);
  await runAt(db, DAY_END, 4);
}

describe('readDetectionJournal', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[DET-55] [CA-DET-33] lists every entry, newest first, and no indicator, while no day is chosen', async () => {
    const db = await openDatabase();
    await runsAroundTheDay(db);

    const screen = await readDetectionJournal(db, {});

    expect(receivedOf(screen)).toStrictEqual([4, 3, 2, 1]);
    expect(screen).toMatchObject({
      zone: 'Europe/Paris',
      address: { values: { from: '', to: '' }, page: 1, errors: {} },
      hasNextPage: false,
      indicators: null,
    });
  });

  it('[CL-DET-24] [CA-DET-33] lists the runs started in the owner’s days of the period, its first instant included and the end of its last day excluded', async () => {
    const db = await openDatabase();
    await runsAroundTheDay(db);

    const screen = await readDetectionJournal(db, { from: DAY, to: DAY });

    expect(receivedOf(screen)).toStrictEqual([3, 2]);
  });

  it.each([
    ['the first day alone', { from: DAY }, [4, 3, 2]],
    ['the last day alone', { to: DAY }, [3, 2, 1]],
  ])(
    '[CL-DET-24] leaves the other side of the period open with %s, and shows no indicator',
    async (_bound, params, received) => {
      const db = await openDatabase();
      await runsAroundTheDay(db);

      const screen = await readDetectionJournal(db, params);

      expect(receivedOf(screen)).toStrictEqual(received);
      expect(screen.indicators).toBeNull();
    },
  );

  it('[CL-DET-24] reads the days of the period in the owner’s zone of display.timeZone', async () => {
    const db = await openDatabase();
    await setOwnerParam(db, 'display.timeZone', 'America/New_York');
    await runAt(db, NEW_YORK_START - LAST_MS, 1);
    await runAt(db, NEW_YORK_START, 2);
    await runAt(db, DAY_END, 3);

    const screen = await readDetectionJournal(db, { from: DAY, to: DAY });

    expect(screen.zone).toBe('America/New_York');
    expect(receivedOf(screen)).toStrictEqual([3, 2]);
  });

  it('[IHM-49] applies no day of a refused period: every entry, no indicator, and the refusal of the field', async () => {
    const db = await openDatabase();
    await runsAroundTheDay(db);

    const screen = await readDetectionJournal(db, { from: '2026-11-18', to: DAY });

    expect(receivedOf(screen)).toStrictEqual([4, 3, 2, 1]);
    expect(screen.indicators).toBeNull();
    expect(screen.address.errors).toStrictEqual({
      to: 'The last day is before the first day: choose the first day or a later one.',
    });
  });

  it('[DET-56] [DET-25] [CA-DET-33] gives the quality indicators and the bands of the period once both of its days are chosen', async () => {
    const db = await openDatabase();
    await insertEventType(db);
    const player = await insertUnmappedPlayer(db, {
      displayName: 'Orvel Tamsin',
      status: 'paused',
    });
    const inDay = { createdAt: new Date(DAY_START), detectionConfidence: 77 };
    await insertDetectedEvent(db, { playerId: player.id, overrides: inDay });
    await insertDetectedEvent(db, {
      playerId: player.id,
      overrides: { ...inDay, createdAt: new Date(DAY_END) },
    });

    const screen = await readDetectionJournal(db, { from: DAY, to: DAY });

    expect(screen.indicators).toStrictEqual({
      models: [
        {
          modelId: null,
          eventsDetected: 1,
          dismissals: [],
          corrections: 0,
          rescues: 0,
          proposalsSubmitted: 0,
        },
      ],
      bands: [{ band: { from: 70, to: 79 }, events: 1, dismissed: 0, dismissalRate: 0 }],
    });
  });

  it('[IHM-18] cuts the entries of the period in pages of display.listPageSize, in the order of the journal, the period applied first', async () => {
    const db = await openDatabase();
    await setOwnerParam(db, 'display.listPageSize', PAGE_SIZE);
    await runAt(db, DAY_END, 0);
    for (let index = 1; index <= PAGE_SIZE + 1; index += 1) {
      await runAt(db, DAY_START + index * MINUTE_MS, index);
    }
    const tiedAt = DAY_START + MINUTE_MS;
    const laterOfTie = await runAt(db, tiedAt, PAGE_SIZE + 2);

    const first = await readDetectionJournal(db, { from: DAY, to: DAY });
    const second = await readDetectionJournal(db, { from: DAY, to: DAY, page: '2' });
    const past = await readDetectionJournal(db, { from: DAY, to: DAY, page: '3' });

    expect(receivedOf(first)).toStrictEqual([11, 10, 9, 8, 7, 6, 5, 4, 3, 2]);
    expect(first.hasNextPage).toBe(true);
    expect(second).toMatchObject({
      address: { page: 2 },
      entries: [
        { taskRunId: laterOfTie, counters: { articlesReceived: 12 } },
        { counters: { articlesReceived: 1 } },
      ],
      hasNextPage: false,
    });
    expect(receivedOf(past)).toStrictEqual([]);
  });

  it('[DET-56] gives the indicators of the period on every page, not on the first alone', async () => {
    const db = await openDatabase();
    await setOwnerParam(db, 'display.listPageSize', PAGE_SIZE);
    for (let index = 1; index <= PAGE_SIZE + 1; index += 1) {
      await runAt(db, DAY_START + index * MINUTE_MS, index);
    }

    const first = await readDetectionJournal(db, { from: DAY, to: DAY });
    const second = await readDetectionJournal(db, { from: DAY, to: DAY, page: '2' });

    expect(second.entries).toHaveLength(1);
    expect(first.indicators).not.toBeNull();
    expect(second.indicators).toStrictEqual(first.indicators);
  });

  it('[IHM-18] stops before the last page on its last entry, and shows the first page for a page that is not one', async () => {
    const db = await openDatabase();
    await setOwnerParam(db, 'display.listPageSize', PAGE_SIZE);
    for (let index = 1; index <= PAGE_SIZE; index += 1) {
      await runAt(db, DAY_START + index * MINUTE_MS, index);
    }

    const full = await readDetectionJournal(db, {});
    const notAPage = await readDetectionJournal(db, { page: 'two' });

    expect(full.hasNextPage).toBe(false);
    expect(receivedOf(notAPage)).toStrictEqual(receivedOf(full));
    expect(notAPage.address.page).toBe(1);
  });
});
