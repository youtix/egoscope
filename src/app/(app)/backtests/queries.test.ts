import { beforeEach, describe, expect, it } from 'vitest';

import { createTestDatabase } from '@/lib/db';
import { setParam } from '@/lib/params';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertEventType,
  insertPlayer,
  insertRequest,
  leaguePlayerId,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { PARAMS, readRequests, requestsQueryOf } from './queries';

import type { Database } from '@/lib/db';
import type { LeaguePlayer } from '@/lib/testing';

// Monday 23 November 2026, in the morning in Paris.
const NOW = toEpochMs(Date.UTC(2026, 10, 23, 9));
const DAY = 86_400_000;
const PAGE_SIZE = 10;
const TO_DO = { status: 'to_do', page: 1 } as const;

describe('requestsQueryOf', () => {
  it('[IHM-26] asks for the requests to do when the address names no status, and for the page that it names', () => {
    expect(requestsQueryOf({})).toStrictEqual({ status: 'to_do', page: NaN });
    expect(requestsQueryOf({ [PARAMS.page]: '3' })).toStrictEqual({ status: 'to_do', page: 3 });
  });

  it.each(['to_do', 'imported', 'canceled'] as const)(
    '[IHM-26] asks for the %s requests when the address names that status',
    (status) => {
      expect(requestsQueryOf({ [PARAMS.status]: status, [PARAMS.page]: '2' })).toStrictEqual({
        status,
        page: 2,
      });
    },
  );

  it('[IHM-26] asks for the requests to do when the status is unknown or given twice', () => {
    expect(requestsQueryOf({ [PARAMS.status]: 'archived' }).status).toBe('to_do');
    expect(requestsQueryOf({ [PARAMS.status]: ['imported', 'canceled'] }).status).toBe('to_do');
    expect(requestsQueryOf({ [PARAMS.status]: 'IMPORTED' }).status).toBe('to_do');
  });
});

describe('readRequests', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    await insertEventType(db);
    const restoreClock = installFakeClock(fixedClock(NOW));
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  /** Writes a request of the invented player, created `days` before now unless `overrides` say otherwise. */
  async function request(
    source: LeaguePlayer,
    days: number,
    overrides: Parameters<typeof insertRequest>[1]['overrides'] = {},
  ) {
    await insertPlayer(db, { source });
    return insertRequest(db, {
      playerId: leaguePlayerId(source),
      overrides: { createdAt: new Date(NOW - days * DAY), ...overrides },
    });
  }

  it('[IHM-26] reads the requests to do, newest first, with the owner’s zone and the instant of the read', async () => {
    const older = await request('p01', 5);
    const newer = await request('p02', 2);
    await request('p03', 9, { status: 'imported', importedAt: new Date(NOW - 8 * DAY) });
    await request('p04', 7, { status: 'canceled', canceledAt: new Date(NOW - 6 * DAY) });

    const page = await readRequests(db, TO_DO, NOW);

    expect(page.requests.map(({ id }) => id)).toStrictEqual([newer.id, older.id]);
    expect(page).toMatchObject({
      query: TO_DO,
      hasNextPage: false,
      zone: 'Europe/Paris',
      at: NOW,
    });
  });

  it('[IHM-26] reads the requests of the status that the query names, whatever its other statuses', async () => {
    await request('p01', 5);
    const imported = await request('p02', 9, {
      status: 'imported',
      importedAt: new Date(NOW - 8 * DAY),
    });
    const canceled = await request('p03', 7, {
      status: 'canceled',
      canceledAt: new Date(NOW - 6 * DAY),
    });

    const importedPage = await readRequests(db, { status: 'imported', page: 1 }, NOW);
    const canceledPage = await readRequests(db, { status: 'canceled', page: 1 }, NOW);

    expect(importedPage.requests).toMatchObject([{ id: imported.id, status: 'imported' }]);
    expect(canceledPage.requests).toMatchObject([{ id: canceled.id, status: 'canceled' }]);
  });

  it('[IHM-26] gives the zone that display.timeZone holds', async () => {
    await db.transaction(async (tx) =>
      setParam(tx, { key: 'display.timeZone', value: 'America/New_York', expectedVersion: 0 }),
    );

    const page = await readRequests(db, TO_DO, NOW);

    expect(page.zone).toBe('America/New_York');
  });

  it('[IHM-18] pages the requests, the page asked being the one read, the first for a page that is no number', async () => {
    await db.transaction(async (tx) =>
      setParam(tx, { key: 'display.listPageSize', value: PAGE_SIZE, expectedVersion: 0 }),
    );
    for (let age = 1; age <= PAGE_SIZE + 1; age += 1) {
      await request('p01', age, { status: 'imported', importedAt: new Date(NOW - age * DAY) });
    }
    const imported = { status: 'imported', page: 1 } as const;

    const first = await readRequests(db, { ...imported, page: NaN }, NOW);
    const second = await readRequests(db, { ...imported, page: 2 }, NOW);
    const beyond = await readRequests(db, { ...imported, page: 3 }, NOW);

    expect(first.requests).toHaveLength(PAGE_SIZE);
    expect(first).toMatchObject({ query: imported, hasNextPage: true });
    expect(second.requests).toHaveLength(1);
    expect(second).toMatchObject({ query: { ...imported, page: 2 }, hasNextPage: false });
    expect(beyond).toMatchObject({
      requests: [],
      query: { ...imported, page: 3 },
      hasNextPage: false,
    });
  });
});
