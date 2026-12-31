import { describe, expect, it, onTestFinished } from 'vitest';

import { createTestDatabase } from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertDetectedEvent,
  insertEventType,
  insertPlayer,
  leaguePlayerId,
  MEDIA_STORM,
  setOwnerParam,
} from '@/lib/testing';
import { toEpochMs } from '@/lib/time';

import { readDetectedEventsScreen } from './queries';

import type { DetectedEventsScreen } from './queries';
import type { DetectedEventsQuery } from './schema';
import type { Database } from '@/lib/db';
import type { NewEventRow } from '@/lib/events';

const NO_FILTER: DetectedEventsQuery = {
  status: null,
  playerId: null,
  eventTypeId: null,
  page: 1,
};
// The smallest page size that display.listPageSize accepts.
const SMALLEST_PAGE_SIZE = 10;
const FEUD = { id: 'locker-room-feud', name: 'Locker-room feud' };
const P01 = leaguePlayerId('p01');
const P02 = leaguePlayerId('p02');
const DISMISSED = {
  detectedStatus: 'dismissed',
  dismissalReason: 'not_an_event',
  dismissedAt: new Date(0),
} as const;
// Sunday 8 November 2026, noon in New York.
const CREATED = toEpochMs(Date.UTC(2026, 10, 8, 17, 0));
const HOUR = 3_600_000;

/** A database of the test's own, closed when the test ends, with two players and two types. */
async function openDatabase(): Promise<Database> {
  const database = await createTestDatabase();
  onTestFinished(database.close);
  const { db } = database;
  await insertPlayer(db, { source: 'p01', overrides: { displayName: 'Ansel Varga' } });
  await insertPlayer(db, { source: 'p02', overrides: { displayName: 'Bo Quillfeather' } });
  await insertEventType(db);
  await insertEventType(db, FEUD);
  return db;
}

/** A detected media storm of the first player, created `hour` hours after the first; `overrides` replaces any column. */
async function detected(
  db: Database,
  hour: number,
  { playerId = P01, ...overrides }: Partial<NewEventRow> = {},
): Promise<number> {
  const eventTypeId = overrides.eventTypeId ?? MEDIA_STORM;
  const row = await insertDetectedEvent(db, {
    playerId,
    overrides: {
      sheetEventTypeId: eventTypeId,
      createdAt: new Date(CREATED + hour * HOUR),
      ...overrides,
    },
  });
  return row.id;
}

const idsOf = ({ lines }: DetectedEventsScreen): readonly number[] => lines.map(({ id }) => id);

const BOTH_PLAYERS = [
  { id: P01, name: 'Ansel Varga' },
  { id: P02, name: 'Bo Quillfeather' },
];
const BOTH_TYPES = [FEUD, { id: MEDIA_STORM, name: 'Media storm' }];

/**
 * Two events that the filter of the first player's media storms detected keeps, then one
 * that differs from them by its status alone, one by its player and one by its type.
 */
async function seedFiltered(db: Database) {
  const kept = await detected(db, 1);
  const dismissed = await detected(db, 2, DISMISSED);
  const keptLater = await detected(db, 3);
  const otherPlayer = await detected(db, 4, { playerId: P02 });
  const otherType = await detected(db, 5, { eventTypeId: FEUD.id });
  return { kept, dismissed, keptLater, otherPlayer, otherType };
}

/**
 * One event more than a page holds, after the only event of the second player and of the
 * second type, which is the oldest; gives them newest first.
 */
async function seedPages(db: Database): Promise<readonly number[]> {
  await setOwnerParam(db, 'display.listPageSize', SMALLEST_PAGE_SIZE);
  const oldest = await detected(db, 0, { playerId: P02, eventTypeId: FEUD.id });
  const newer: number[] = [];
  for (let hour = 1; hour <= SMALLEST_PAGE_SIZE + 1; hour += 1) {
    newer.push(await detected(db, hour));
  }
  return [...newer.toReversed(), oldest];
}

describe('readDetectedEventsScreen', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[IHM-32] gives the lines that the status, the player and the type keep together, newest first, and every option', async () => {
    const db = await openDatabase();
    const { kept, keptLater } = await seedFiltered(db);
    const asked = { status: 'detected', playerId: P01, eventTypeId: MEDIA_STORM, page: 1 } as const;

    const screen = await readDetectedEventsScreen(db, asked);

    expect(screen.query).toStrictEqual(asked);
    expect(idsOf(screen)).toStrictEqual([keptLater, kept]);
    expect(screen.hasNextPage).toBe(false);
    expect(screen.players).toStrictEqual(BOTH_PLAYERS);
    expect(screen.types).toStrictEqual(BOTH_TYPES);
  });

  it('[IHM-32] gives every event newest first without a filter, or those of one status', async () => {
    const db = await openDatabase();
    const { kept, dismissed, keptLater, otherPlayer, otherType } = await seedFiltered(db);

    const all = await readDetectedEventsScreen(db, NO_FILTER);
    const onlyDismissed = await readDetectedEventsScreen(db, {
      ...NO_FILTER,
      status: 'dismissed',
    });

    expect(idsOf(all)).toStrictEqual([otherType, otherPlayer, keptLater, dismissed, kept]);
    expect(idsOf(onlyDismissed)).toStrictEqual([dismissed]);
  });

  it('[IHM-32] applies no filter for a player or a type that no option lists, one that is no uuid included', async () => {
    const db = await openDatabase();
    const first = await detected(db, 1);
    const second = await detected(db, 2, DISMISSED);
    // The second player and the second type are stored but have no detected event.
    const unlisted = [
      { playerId: 'not-a-uuid', eventTypeId: 'unknown-type' },
      { playerId: P02, eventTypeId: FEUD.id },
    ];

    for (const filter of unlisted) {
      const screen = await readDetectedEventsScreen(db, { ...NO_FILTER, ...filter });
      expect(screen.query).toStrictEqual(NO_FILTER);
      expect(idsOf(screen)).toStrictEqual([second, first]);
    }
  });

  it('[IHM-32] gives the zone of display.timeZone', async () => {
    const db = await openDatabase();
    await setOwnerParam(db, 'display.timeZone', 'Pacific/Auckland');

    const screen = await readDetectedEventsScreen(db, NO_FILTER);

    expect(screen.zone).toBe('Pacific/Auckland');
  });

  it('[IHM-18] gives the first page of the events, offering the choices of every page', async () => {
    const db = await openDatabase();
    const newestFirst = await seedPages(db);

    const first = await readDetectedEventsScreen(db, NO_FILTER);

    expect(idsOf(first)).toStrictEqual(newestFirst.slice(0, SMALLEST_PAGE_SIZE));
    expect(first.hasNextPage).toBe(true);
    expect(first.players).toStrictEqual(BOTH_PLAYERS);
    expect(first.types).toStrictEqual(BOTH_TYPES);
  });

  it('[IHM-18] gives the following events on the second page, which says that none follows', async () => {
    const db = await openDatabase();
    const newestFirst = await seedPages(db);

    const second = await readDetectedEventsScreen(db, { ...NO_FILTER, page: 2 });

    expect(idsOf(second)).toStrictEqual(newestFirst.slice(SMALLEST_PAGE_SIZE));
    expect(second.hasNextPage).toBe(false);
  });

  it('[IHM-18] gives no line for a page past the last, under its own number', async () => {
    const db = await openDatabase();
    await seedPages(db);

    const past = await readDetectedEventsScreen(db, { ...NO_FILTER, page: 3 });

    expect(past.query.page).toBe(3);
    expect(past.lines).toStrictEqual([]);
    expect(past.hasNextPage).toBe(false);
  });
});
