import { and, asc, eq, gt, or } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { backtestRequests, createTestDatabase, games, teamSourceRefs } from '@/lib/db';
import { setParam, setUiSetting } from '@/lib/params';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertEventType,
  insertLeagueSeason,
  insertPlayer,
  insertRequest,
  leaguePlayerId,
  MEDIA_STORM,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { inProgress, list, requestsOfPlayer, requestsToDo } from './queries';

import type { Database } from '@/lib/db';
import type { LeaguePlayer, RequestFactoryOptions, RequestRow } from '@/lib/testing';

// Sunday 8 November 2026, noon in New York.
const NOW = toEpochMs(Date.UTC(2026, 10, 8, 17, 0));
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const LONG_AGO = 400 * DAY;
const VERY_LONG_AGO = 4000 * DAY;
const PAGE_SIZE = 10;

const ago = (ms: number) => new Date(NOW - ms);

/** A request of the player as `requestsOfPlayer` reads it, an initial request asked by hand. */
const playerRequest = (row: RequestRow, status: RequestRow['status'], ageMs: number) => ({
  id: row.id,
  reference: row.reference,
  kind: 'initial',
  trigger: 'manual_action',
  origin: 'manual',
  status,
  createdAt: NOW - ageMs,
});

/** The team of the league that the source names `ref`. */
async function teamIdOf(db: Database, ref: string): Promise<number> {
  const [team] = await db
    .select({ id: teamSourceRefs.teamId })
    .from(teamSourceRefs)
    .where(eq(teamSourceRefs.sourceTeamRef, ref));
  if (team === undefined) {
    throw new Error(`The team ${ref} is missing from the league`);
  }
  return team.id;
}

/** The first game of the league's team `ref` that is scheduled after now. */
async function nextGameOf(db: Database, ref: string) {
  const teamId = await teamIdOf(db, ref);
  const ofTeam = or(eq(games.homeTeamId, teamId), eq(games.awayTeamId, teamId));
  const later = gt(games.scheduledStartAt, new Date(NOW));
  const [game] = await db
    .select()
    .from(games)
    .where(and(ofTeam, eq(games.status, 'scheduled'), later))
    .orderBy(asc(games.scheduledStartAt))
    .limit(1);
  if (game === undefined) {
    throw new Error(`The team ${ref} has no game left`);
  }
  return game;
}

/** Follows p01 and p04 on team 1, p02 on team 2 and p03 without a team, and asks for the requests of the lists. */
async function leagueRequests(db: Database) {
  await insertLeagueSeason(db, '2025-26');
  await insertLeagueSeason(db, '2026-27');
  await insertPlayer(db, { source: 'p01', overrides: { currentTeamId: await teamIdOf(db, '1') } });
  await insertPlayer(db, { source: 'p02', overrides: { currentTeamId: await teamIdOf(db, '2') } });
  await insertPlayer(db, { source: 'p03' });
  // A second player of team 1: a player has one request to do at a time.
  await insertPlayer(db, { source: 'p04', overrides: { currentTeamId: await teamIdOf(db, '1') } });
  const requests = {
    firstOfP01: await insertRequest(db, {
      playerId: leaguePlayerId('p01'),
      overrides: { createdAt: ago(5 * DAY) },
    }),
    ofP02: await insertRequest(db, {
      playerId: leaguePlayerId('p02'),
      overrides: { createdAt: ago(4 * DAY) },
    }),
    ofP04: await insertRequest(db, {
      playerId: leaguePlayerId('p04'),
      overrides: { createdAt: ago(3 * DAY) },
    }),
    ofP03: await insertRequest(db, {
      playerId: leaguePlayerId('p03'),
      overrides: { createdAt: ago(2 * DAY) },
    }),
  };
  return requests;
}

/** The identifiers of a read's requests, in its order. */
const idsOf = (requests: readonly Readonly<{ id: number }>[]) => requests.map(({ id }) => id);

describe('the lists of backtest requests', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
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

  type Overrides = RequestFactoryOptions['overrides'];

  /** Writes a request to do of the invented player, created `ageMs` before now unless `overrides` say otherwise. */
  async function request(
    source: LeaguePlayer,
    ageMs: number,
    overrides: Overrides = {},
  ): Promise<RequestRow> {
    await insertPlayer(db, { source });
    return insertRequest(db, {
      playerId: leaguePlayerId(source),
      overrides: { createdAt: ago(ageMs), ...overrides },
    });
  }

  /** Writes an imported request of the invented player. */
  async function imported(source: LeaguePlayer, ageMs: number) {
    return request(source, ageMs, { status: 'imported', importedAt: ago(ageMs - HOUR) });
  }

  /** Records a copy of the request's prompt at `at`. */
  async function copy(requestId: number, at: number) {
    await db
      .update(backtestRequests)
      .set({ lastCopiedAt: new Date(at) })
      .where(eq(backtestRequests.id, requestId));
  }

  /** The display name of the invented player, who is followed. */
  async function nameOf(source: LeaguePlayer) {
    const { displayName } = await insertPlayer(db, { source });
    return displayName;
  }

  describe('the to-do list', () => {
    it('[BKT-17] [CL-IHM-16] returns the requests to do oldest first, with their ranks, and leaves the others out', async () => {
      const middle = await request('p01', 5 * DAY);
      const newest = await request('p02', 2 * DAY);
      const oldest = await request('p03', 9 * DAY);
      await imported('p04', 20 * DAY);
      await request('p05', 30 * DAY, { status: 'canceled', canceledAt: ago(29 * DAY) });

      const todo = await requestsToDo(db, NOW);

      expect(idsOf(todo)).toStrictEqual([oldest.id, middle.id, newest.id]);
      expect(todo.map(({ rank }) => rank)).toStrictEqual([1, 2, 3]);
      expect(todo.map(({ status }) => status)).toStrictEqual(['to_do', 'to_do', 'to_do']);
    });

    it('[BKT-17] orders the requests created at one instant by their identifiers', async () => {
      const first = await request('p02', DAY);
      const second = await request('p01', DAY);
      const third = await request('p03', DAY);
      // A saved row moves to the end of its table: the identifiers, not the storage, break the tie.
      await copy(first.id, NOW - HOUR);

      const todo = await requestsToDo(db, NOW);

      expect(idsOf(todo)).toStrictEqual([first.id, second.id, third.id]);
    });

    it('[BKT-19] [CL-BKT-21] [CA-VUE-07] [VUE-07] leaves a request to do alone at any age: it stays to do, keeps its rank and launches nothing', async () => {
      const ancient = await request('p01', LONG_AGO);
      await request('p02', DAY);
      const fetchSpy = vi.spyOn(globalThis, 'fetch');
      onTestFinished(() => {
        fetchSpy.mockRestore();
      });
      const stored = await db.select().from(backtestRequests);

      const reads = [
        await requestsToDo(db, NOW),
        await requestsToDo(db, toEpochMs(NOW + LONG_AGO)),
        await requestsToDo(db, toEpochMs(NOW + VERY_LONG_AGO)),
      ];

      expect(await db.select().from(backtestRequests)).toStrictEqual(stored);
      for (const read of reads) {
        expect(read).toMatchObject([
          { id: ancient.id, status: 'to_do', rank: 1 },
          { status: 'to_do', rank: 2 },
        ]);
      }
      expect(fetchSpy).not.toHaveBeenCalled();
    });
  });

  describe('the list by status', () => {
    it('[BKT-17] lists the requests to do by default, with their player, trigger, origin, rank and copy state', async () => {
      await request('p02', 8 * DAY);
      const todo = await request('p01', 3 * DAY, { promptProducedAt: ago(2 * DAY) });
      await imported('p03', 12 * DAY);
      await copy(todo.id, NOW - HOUR);

      const page = await list(db, NOW);

      expect(page).toMatchObject({ page: 1, hasNextPage: false });
      expect(page.requests).toMatchObject([
        {
          id: todo.id,
          reference: todo.reference,
          player: { id: leaguePlayerId('p01'), displayName: await nameOf('p01') },
          kind: 'initial',
          trigger: 'manual_action',
          origin: 'manual',
          status: 'to_do',
          createdAt: todo.createdAt.getTime(),
          rank: 2,
          lastCopiedAt: NOW - HOUR,
          isCopiedTextStale: false,
        },
        { rank: 1 },
      ]);
    });

    it('[BKT-17] lists the requests of one status, newest first, with no rank once they are not to do', async () => {
      const done = await imported('p01', 30 * DAY);
      await request('p01', 3 * DAY);
      const other = await imported('p02', 12 * DAY);
      const last = await imported('p01', 5 * DAY);
      await request('p03', 7 * DAY, { status: 'canceled', canceledAt: ago(6 * DAY) });

      const imports = await list(db, NOW, { status: 'imported' });

      expect(idsOf(imports.requests)).toStrictEqual([last.id, other.id, done.id]);
      expect(imports.requests.map(({ rank }) => rank)).toStrictEqual([null, null, null]);
    });

    it('[IHM-18] pages the requests by display.listPageSize and gives the first page for an invalid page number', async () => {
      await db.transaction(async (tx) =>
        setParam(tx, { key: 'display.listPageSize', value: PAGE_SIZE, expectedVersion: 0 }),
      );
      const written: RequestRow[] = [];
      for (let age = 1; age <= PAGE_SIZE + 1; age += 1) {
        written.push(await imported('p01', age * DAY));
      }
      const newestFirst = idsOf(written);

      const first = await list(db, NOW, { status: 'imported' });
      const second = await list(db, NOW, { status: 'imported', page: 2 });
      const invalid = await Promise.all(
        [0, -1, 1.5, NaN, Infinity].map(async (page) =>
          list(db, NOW, { status: 'imported', page }),
        ),
      );

      expect(idsOf(first.requests)).toStrictEqual(newestFirst.slice(0, PAGE_SIZE));
      expect(first).toMatchObject({ page: 1, hasNextPage: true });
      expect(idsOf(second.requests)).toStrictEqual(newestFirst.slice(PAGE_SIZE));
      expect(second).toMatchObject({ page: 2, hasNextPage: false });
      expect(invalid).toStrictEqual(Array.from({ length: 5 }, () => first));
    });
  });

  describe('the last page of the list', () => {
    it('[IHM-18] has no next page when the last page holds exactly display.listPageSize requests', async () => {
      await db.transaction(async (tx) =>
        setParam(tx, { key: 'display.listPageSize', value: PAGE_SIZE, expectedVersion: 0 }),
      );
      const written: RequestRow[] = [];
      for (let age = 1; age <= PAGE_SIZE; age += 1) {
        written.push(await imported('p01', age * DAY));
      }

      const exact = await list(db, NOW, { status: 'imported' });
      const beyond = await list(db, NOW, { status: 'imported', page: 2 });

      expect(idsOf(exact.requests)).toStrictEqual(idsOf(written));
      expect(exact).toMatchObject({ page: 1, hasNextPage: false });
      expect(beyond).toStrictEqual({ requests: [], page: 2, hasNextPage: false });
    });
  });

  describe('the deadline of the lists', () => {
    it('[BKT-16] [BKT-17] gives each request the next game of its own player in the to-do list and in the list by status', async () => {
      const requests = await leagueRequests(db);
      const [gameOfP01, gameOfP02] = [await nextGameOf(db, '1'), await nextGameOf(db, '2')];
      const gameFor = (game: typeof gameOfP01, teamId: number) => ({
        deadline: { kind: 'game', scheduledStartAt: game.scheduledStartAt.getTime() },
        nextGame: {
          gameId: game.id,
          phase: game.phase,
          venue: game.homeTeamId === teamId ? 'home' : 'away',
        },
      });
      const expectedOfP01 = gameFor(gameOfP01, await teamIdOf(db, '1'));
      const expectedOfP02 = gameFor(gameOfP02, await teamIdOf(db, '2'));
      const expectedOfP03 = {
        deadline: { kind: 'no_game_scheduled', reason: 'player_without_team' },
        nextGame: null,
      };
      // The two players have different next games, so that mixing them up shows.
      expect(gameOfP02.id).not.toBe(gameOfP01.id);

      const todo = await requestsToDo(db, NOW);
      const page = await list(db, NOW);

      const expected = [
        { id: requests.firstOfP01.id, ...expectedOfP01 },
        { id: requests.ofP02.id, ...expectedOfP02 },
        { id: requests.ofP04.id, ...expectedOfP01 },
        { id: requests.ofP03.id, ...expectedOfP03 },
      ];
      expect(todo).toMatchObject(expected);
      expect(page.requests).toMatchObject(expected.toReversed());
    });

    it('[BKT-16] gives the deadline in the lists of the requests that are not to do', async () => {
      const requests = await leagueRequests(db);
      const gameOfP02 = await nextGameOf(db, '2');
      await db
        .update(backtestRequests)
        .set({ status: 'imported', importedAt: new Date(NOW) })
        .where(eq(backtestRequests.id, requests.ofP02.id));

      const imports = await list(db, NOW, { status: 'imported' });

      expect(imports.requests).toMatchObject([
        {
          id: requests.ofP02.id,
          deadline: { kind: 'game', scheduledStartAt: gameOfP02.scheduledStartAt.getTime() },
          nextGame: { gameId: gameOfP02.id },
        },
      ]);
    });
  });

  describe('the request in progress', () => {
    it('[IHM-40] [CL-IHM-13] gives the request to do copied most recently with the number of the other copied ones', async () => {
      const first = await request('p01', 9 * DAY);
      const latest = await request('p02', 8 * DAY);
      const third = await request('p03', 7 * DAY);
      await request('p04', 6 * DAY);
      const done = await imported('p05', 5 * DAY);
      await copy(first.id, NOW - 3 * DAY);
      await copy(latest.id, NOW - HOUR);
      await copy(third.id, NOW - 2 * DAY);
      await copy(done.id, NOW - DAY);

      const banner = await inProgress(db);

      expect(banner).toStrictEqual({
        id: latest.id,
        reference: latest.reference,
        player: { id: leaguePlayerId('p02'), displayName: await nameOf('p02') },
        lastCopiedAt: NOW - HOUR,
        otherCount: 2,
      });
    });

    it('[IHM-40] gives nothing while no request to do was copied, and breaks a tie of copy times by the identifier', async () => {
      const first = await request('p01', 3 * DAY);
      const second = await request('p02', 2 * DAY);
      const done = await imported('p03', 4 * DAY);
      await copy(done.id, NOW - HOUR);

      expect(await inProgress(db)).toBeNull();

      await copy(first.id, NOW - HOUR);
      await copy(second.id, NOW - HOUR);
      await expect(inProgress(db)).resolves.toMatchObject({ id: second.id, otherCount: 1 });
    });

    it('[IHM-40] [CL-IHM-13] shows nothing once hidden, until a prompt is copied after the owner hid it', async () => {
      const first = await request('p01', 3 * DAY);
      const second = await request('p02', 2 * DAY);
      await copy(first.id, NOW - 2 * HOUR);
      const hiddenAt = toEpochMs(NOW - HOUR);
      await db.transaction(async (tx) =>
        setUiSetting(tx, { key: 'inProgressBannerHiddenAt', value: hiddenAt, expectedVersion: 0 }),
      );

      expect(await inProgress(db)).toBeNull();

      await copy(second.id, hiddenAt);
      expect(await inProgress(db)).toBeNull();

      await copy(second.id, hiddenAt + 1);
      await expect(inProgress(db)).resolves.toMatchObject({ id: second.id, otherCount: 1 });
    });
  });

  describe('the banner after a copy of a request that has left the to-do list', () => {
    it('[IHM-40] [CL-IHM-13] shows the banner again once any request, even one since imported, is copied after the owner hid it', async () => {
      const kept = await request('p01', 3 * DAY);
      const gone = await request('p02', 2 * DAY);
      await copy(kept.id, NOW - 3 * HOUR);
      await db.transaction(async (tx) =>
        setUiSetting(tx, {
          key: 'inProgressBannerHiddenAt',
          value: toEpochMs(NOW - 2 * HOUR),
          expectedVersion: 0,
        }),
      );
      expect(await inProgress(db)).toBeNull();

      await copy(gone.id, NOW - HOUR);
      await db
        .update(backtestRequests)
        .set({ status: 'imported', importedAt: new Date(NOW) })
        .where(eq(backtestRequests.id, gone.id));

      await expect(inProgress(db)).resolves.toMatchObject({
        id: kept.id,
        lastCopiedAt: NOW - 3 * HOUR,
        otherCount: 0,
      });
    });

    it('[IHM-40] [CL-IHM-13] keeps the banner hidden when the only copy since the owner hid it is none: copies before it, of any request, change nothing', async () => {
      const kept = await request('p01', 3 * DAY);
      const gone = await request('p02', 2 * DAY);
      await copy(kept.id, NOW - 4 * HOUR);
      await copy(gone.id, NOW - 3 * HOUR);
      await db
        .update(backtestRequests)
        .set({ status: 'canceled', canceledAt: new Date(NOW) })
        .where(eq(backtestRequests.id, gone.id));
      await db.transaction(async (tx) =>
        setUiSetting(tx, {
          key: 'inProgressBannerHiddenAt',
          value: toEpochMs(NOW - 2 * HOUR),
          expectedVersion: 0,
        }),
      );

      expect(await inProgress(db)).toBeNull();
    });
  });

  describe('the requests of a player', () => {
    it('[BKT-12] gives every request of the player, whatever its status, newest first, and no other player’s', async () => {
      const todo = await request('p01', 2 * DAY);
      const done = await imported('p01', 20 * DAY);
      const canceled = await request('p01', 10 * DAY, {
        status: 'canceled',
        canceledAt: ago(9 * DAY),
      });
      await request('p02', DAY);

      const requests = await requestsOfPlayer(db, leaguePlayerId('p01'));

      expect(requests).toStrictEqual([
        playerRequest(todo, 'to_do', 2 * DAY),
        playerRequest(canceled, 'canceled', 10 * DAY),
        playerRequest(done, 'imported', 20 * DAY),
      ]);
    });

    it('[BKT-12] [BKT-17] breaks a tie of creation instants by the newest identifier first, in the list and in the requests of a player', async () => {
      const first = await imported('p01', 5 * DAY);
      const second = await imported('p01', 5 * DAY);

      const requests = await requestsOfPlayer(db, leaguePlayerId('p01'));
      const imports = await list(db, NOW, { status: 'imported' });

      expect(idsOf(requests)).toStrictEqual([second.id, first.id]);
      expect(idsOf(imports.requests)).toStrictEqual([second.id, first.id]);
    });

    it('[BKT-12] gives nothing for a player without a request, for an unknown player and for a malformed identifier', async () => {
      await insertPlayer(db);

      await expect(requestsOfPlayer(db, leaguePlayerId('p01'))).resolves.toStrictEqual([]);
      await expect(requestsOfPlayer(db, leaguePlayerId('p05'))).resolves.toStrictEqual([]);
      await expect(requestsOfPlayer(db, 'not-a-player')).resolves.toStrictEqual([]);
    });

    it('[BKT-01] derives the origin from the trigger and the kind', async () => {
      await insertPlayer(db);
      const cases = [
        ['detection', 'initial', 'from_detection'],
        ['detection', 'supplement', 'from_detection'],
        ['manual_action', 'initial', 'manual'],
        ['manual_action', 'full_redo', 'manual'],
        ['detection', 'full_redo', 'manual'],
        ['manual_action', 'supplement', 'supplementary'],
        ['type_validated', 'supplement', 'supplementary'],
        ['incomplete_import', 'supplement', 'supplementary'],
      ] as const;
      for (const [index, [trigger, kind]] of cases.entries()) {
        await insertRequest(db, {
          playerId: leaguePlayerId('p01'),
          overrides: {
            trigger,
            kind,
            status: 'imported',
            importedAt: ago(HOUR),
            createdAt: ago((index + 1) * DAY),
            triggerEventTypeId: trigger === 'type_validated' ? MEDIA_STORM : null,
          },
        });
      }

      const requests = await requestsOfPlayer(db, leaguePlayerId('p01'));

      expect(requests.map(({ trigger, kind, origin }) => [trigger, kind, origin])).toStrictEqual(
        cases,
      );
    });
  });
});
