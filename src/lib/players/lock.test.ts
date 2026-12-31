import { eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createTestDatabase, events, followedPlayers } from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertDetectedEvent,
  insertEventType,
  insertPlayer,
} from '@/lib/testing';

import { lockPlayer, lockPlayerOfEvent, lockPlayers } from './lock';
import { get } from './queries';
import { declinePauseSuggestion, pause } from './status';

import type { PlayerLockStrength } from './lock';
import type { Database, Transaction } from '@/lib/db';

const LOW_ID = '1b4e28ba-2fa1-41d2-883f-0016d3cca427';
const HIGH_ID = 'e4f8c2a0-7d3b-4c19-9a6e-5b2d8f1c3e70';
const UNKNOWN_ID = '6f1c2a4e-9b7d-4c3a-8e5f-1a2b3c4d5e6f';
const LOW_NAME = 'Zeke Marlow';
const UNKNOWN_EVENT_ID = 999_999;
// The player of an event, read without a lock then with the lock of the event's row.
const PLAYER_OF_EVENT = 'select "player_id" from "events" where "events"."id" = $1';
const LOCK_OF_EVENT = `${PLAYER_OF_EVENT} for update`;
const RELEASED = ['release savepoint sp1'];
const ROLLED_BACK = ['rollback to savepoint sp1'];

// Each strength with the words of its clause, as the database receives them.
const STRENGTHS = [
  ['update', 'for update'],
  ['no key update', 'for no key update'],
  ['share', 'for share'],
] as const satisfies readonly (readonly [PlayerLockStrength, string])[];

/** The lock of one player's row, as the database receives it. */
function lockOfOne(clause: string): string {
  return `select "id" from "followed_players" where "followed_players"."id" = $1 ${clause}`;
}

/** The lock of two players' rows, as the database receives it. */
function lockOfTwo(clause: string): string {
  return `select "id" from "followed_players" where "followed_players"."id" in ($1, $2) order by "followed_players"."id" asc ${clause}`;
}

type Statement = Readonly<{ query: string; params: readonly unknown[] }>;

/** Notes every statement that `session` sends from now on, as its query logger receives it. */
function recordStatements(session: Transaction, statements: Statement[]): void {
  Object.assign(session._.session, {
    logger: {
      logQuery: (query: string, params: readonly unknown[]) => {
        statements.push({ query, params });
      },
    },
  });
}

describe('the lock of followed players’ rows', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    // The higher identifier first, so that no order of insertion passes for ascending.
    await insertPlayer(db, { source: 'p02', overrides: { id: HIGH_ID } });
    await insertPlayer(db, { source: 'p01', overrides: { id: LOW_ID, displayName: LOW_NAME } });
    return database.close;
  }, DATABASE_TEST_TIMEOUT_MS);

  /** The statements that `work` sends inside one transaction, and what it answers. */
  async function recorded<T>(work: (tx: Transaction) => Promise<T>) {
    const statements: Statement[] = [];
    const answer = await db.transaction(async (tx) => {
      recordStatements(tx, statements);
      return work(tx);
    });
    return { statements, answer };
  }

  /**
   * What `work` sends, each statement with its parameters, but for the two reads of the
   * player by `lockPlayer` and the changes that the test itself makes to the event.
   */
  async function locking(work: (tx: Transaction) => Promise<void>) {
    const reads = await recorded(async (tx) => get(tx, LOW_ID));
    const ofThePlayer = new Set(reads.statements.map(({ query }) => query));
    const { statements } = await recorded(work);
    return statements
      .filter(({ query }) => !ofThePlayer.has(query) && !/^(?:update|delete) /u.test(query))
      .map(({ query, params }) => [query, ...params]);
  }

  it.each(STRENGTHS)(
    '[CL-IHM-18] locks the row of one player with the strength %s first, then answers that player as get does',
    async (strength, clause) => {
      const { statements, answer } = await recorded(async (tx) => lockPlayer(tx, LOW_ID, strength));

      expect(statements[0]).toStrictEqual({ query: lockOfOne(clause), params: [LOW_ID] });
      expect(answer?.displayName).toBe(LOW_NAME);
      expect(answer).toStrictEqual(await get(db, LOW_ID));
    },
  );

  it('[CL-IHM-18] reads the player after the lock: a policy shows them only to a transaction that holds a row lock on the table', async () => {
    // Every select … for share or for update takes the row share lock on the table, so that a
    // read made before the lock would find no player.
    await db.execute(sql`create role lock_watcher`);
    await db.execute(sql`grant usage on schema public to lock_watcher`);
    await db.execute(sql`grant all on all tables in schema public to lock_watcher`);
    await db.execute(sql`grant all on all sequences in schema public to lock_watcher`);
    await db.execute(sql`alter table followed_players enable row level security`);
    await db.execute(
      sql`create policy rows_under_row_lock on followed_players using (exists (select 1 from pg_locks where locktype = 'relation' and relation = 'followed_players'::regclass and mode = 'RowShareLock' and pid = pg_backend_pid() and granted))`,
    );

    const locked = await db.transaction(async (tx) => {
      await tx.execute(sql`set local role lock_watcher`);
      return lockPlayer(tx, LOW_ID, 'update');
    });

    expect(locked).toMatchObject({ id: LOW_ID, displayName: LOW_NAME });
  });

  it('[CL-IHM-18] answers the player with what the same transaction wrote before', async () => {
    const { answer } = await recorded(async (tx) => {
      await tx
        .update(followedPlayers)
        .set({ displayName: 'Zeke Quillon' })
        .where(eq(followedPlayers.id, LOW_ID));
      return lockPlayer(tx, LOW_ID, 'no key update');
    });

    expect(answer?.displayName).toBe('Zeke Quillon');
  });

  it('[CL-IHM-19] answers null for a malformed identifier, with no statement, and for an unknown one', async () => {
    const malformed = await recorded(async (tx) => lockPlayer(tx, 'not-a-player', 'update'));
    const unknown = await recorded(async (tx) => lockPlayer(tx, UNKNOWN_ID, 'update'));

    expect(malformed).toStrictEqual({ statements: [], answer: null });
    expect(unknown.answer).toBeNull();
  });

  it.each([
    ['pause', async (tx: Transaction) => pause(tx, LOW_ID, { expectedVersion: 1 })],
    ['declinePauseSuggestion', async (tx: Transaction) => declinePauseSuggestion(tx, LOW_ID, 1)],
  ] as const)(
    '[CL-IHM-18] %s first locks the row of the player for update',
    async (_name, operation) => {
      const { statements, answer } = await recorded(operation);

      expect(answer).toStrictEqual({ ok: true, value: undefined });
      expect(statements[0]).toStrictEqual({ query: lockOfOne('for update'), params: [LOW_ID] });
    },
  );

  it.each(STRENGTHS)(
    'locks the rows of several players with the strength %s in one statement that the database orders, each player once',
    async (strength, clause) => {
      const { statements, answer } = await recorded(async (tx) =>
        lockPlayers(tx, [HIGH_ID, LOW_ID, HIGH_ID], strength),
      );

      expect(statements).toStrictEqual([{ query: lockOfTwo(clause), params: [HIGH_ID, LOW_ID] }]);
      expect([...answer]).toStrictEqual([LOW_ID, HIGH_ID]);
    },
  );

  it('leaves out of its answer an unknown identifier and a malformed one, which it never sends', async () => {
    const { statements, answer } = await recorded(async (tx) =>
      lockPlayers(tx, [UNKNOWN_ID, HIGH_ID, 'not-a-player', LOW_ID], 'no key update'),
    );

    expect(statements.map(({ params }) => params)).toStrictEqual([[UNKNOWN_ID, HIGH_ID, LOW_ID]]);
    expect([...answer]).toStrictEqual([LOW_ID, HIGH_ID]);
  });

  it('sends no statement and answers an empty set for no identifier or a malformed one alone', async () => {
    const { statements, answer } = await recorded(async (tx) => [
      await lockPlayers(tx, [], 'update'),
      await lockPlayers(tx, ['not-a-player'], 'update'),
    ]);

    expect(statements).toStrictEqual([]);
    expect(answer.map((locked) => [...locked])).toStrictEqual([[], []]);
  });

  describe('of the player of an event, then of the event', () => {
    type Change = (tx: Transaction) => Promise<unknown>;

    let eventId: number;

    beforeEach(async () => {
      await insertEventType(db);
      ({ id: eventId } = await insertDetectedEvent(db, { playerId: LOW_ID }));
    }, DATABASE_TEST_TIMEOUT_MS);

    const movedTo =
      (playerId: string): Change =>
      async (tx) =>
        tx.update(events).set({ playerId }).where(eq(events.id, eventId));

    /** Makes one of `changes` just before each savepoint that `tx` opens, then none. */
    function changeBeforeSavepoints(tx: Transaction, changes: readonly Change[]): void {
      const begin = tx.transaction.bind(tx);
      const opening = vi.spyOn(tx, 'transaction');
      for (const change of changes) {
        opening.mockImplementationOnce(async (work) => {
          await change(tx);
          return begin(work);
        });
      }
    }

    /** The statements of one round that finds the event at `playerId` and ends as `ending` says. */
    const round = (playerId: string, ending: readonly string[]) => [
      [PLAYER_OF_EVENT, eventId],
      ['savepoint sp1'],
      [lockOfOne('for no key update'), playerId],
      [LOCK_OF_EVENT, eventId],
      ending,
    ];

    it('locks the player for no key update, then the event for update, in a savepoint that it releases', async () => {
      const statements = await locking(async (tx) => lockPlayerOfEvent(tx, eventId));

      expect(statements).toStrictEqual(round(LOW_ID, RELEASED));
    });

    it('releases both locks and starts again at the new player when the event changed its player between the two reads', async () => {
      const statements = await locking(async (tx) => {
        changeBeforeSavepoints(tx, [movedTo(HIGH_ID)]);
        await lockPlayerOfEvent(tx, eventId);
      });

      expect(statements).toStrictEqual([
        ...round(LOW_ID, ROLLED_BACK),
        ...round(HIGH_ID, RELEASED),
      ]);
    });

    it('throws after three rounds that each found the event at another player, every lock released', async () => {
      const statements = await locking(async (tx) => {
        // A fourth round would find the event where it left it, and succeed.
        changeBeforeSavepoints(tx, [movedTo(HIGH_ID), movedTo(LOW_ID), movedTo(HIGH_ID)]);
        await expect(lockPlayerOfEvent(tx, eventId)).rejects.toThrow(
          `Event ${String(eventId)} changed its player in each of 3 attempts to lock it.`,
        );
      });

      expect(statements).toStrictEqual([
        ...round(LOW_ID, ROLLED_BACK),
        ...round(HIGH_ID, ROLLED_BACK),
        ...round(LOW_ID, ROLLED_BACK),
      ]);
    });

    it('answers after one round for an event deleted between the two reads', async () => {
      const statements = await locking(async (tx) => {
        changeBeforeSavepoints(tx, [async () => tx.delete(events).where(eq(events.id, eventId))]);
        await lockPlayerOfEvent(tx, eventId);
      });

      expect(statements).toStrictEqual(round(LOW_ID, RELEASED));
    });

    it('locks nothing for an unknown event', async () => {
      const statements = await locking(async (tx) => lockPlayerOfEvent(tx, UNKNOWN_EVENT_ID));

      expect(statements).toStrictEqual([[PLAYER_OF_EVENT, UNKNOWN_EVENT_ID]]);
    });

    it('passes an error of the database through unchanged', async () => {
      const dropped = new Error('Connection terminated unexpectedly');

      await expect(
        db.transaction(async (tx) => {
          vi.spyOn(tx, 'transaction').mockRejectedValueOnce(dropped);
          await lockPlayerOfEvent(tx, eventId);
        }),
      ).rejects.toBe(dropped);
    });
  });
});
