import { eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { createTestDatabase, followedPlayers } from '@/lib/db';
import { DATABASE_TEST_TIMEOUT_MS, insertPlayer } from '@/lib/testing';

import { lockPlayers, requestablePlayer } from './request-player';

import type { Database, Transaction } from '@/lib/db';

const LOW_ID = '1b4e28ba-2fa1-41d2-883f-0016d3cca427';
const HIGH_ID = 'e4f8c2a0-7d3b-4c19-9a6e-5b2d8f1c3e70';
const UNKNOWN_ID = '6f1c2a4e-9b7d-4c3a-8e5f-1a2b3c4d5e6f';
const LOW_NAME = 'Zeke Marlow';

/** The lock of `playerCount` players' rows, as the database receives it. */
function lockOf(playerCount: number): string {
  const params = Array.from({ length: playerCount }, (_, index) => `$${String(index + 1)}`);
  return `select "id", "status" from "followed_players" where "followed_players"."id" in (${params.join(', ')}) order by "followed_players"."id" asc for share`;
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

describe('the player of a new backtest request', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    await insertPlayer(db, { source: 'p01', overrides: { id: LOW_ID, displayName: LOW_NAME } });
    await insertPlayer(db, { source: 'p02', overrides: { id: HIGH_ID } });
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

  it('[JOU-19] locks the rows of the players for share, each once and in ascending id, whatever the order it is given', async () => {
    const { statements } = await recorded(async (tx) =>
      lockPlayers(tx, [HIGH_ID, LOW_ID, HIGH_ID]),
    );

    expect(statements).toStrictEqual([{ query: lockOf(2), params: [LOW_ID, HIGH_ID] }]);
  });

  it('[JOU-19] [CL-JOU-05] answers the status of each locked player as his transaction last wrote it, and leaves out an id that names no player', async () => {
    const { answer } = await recorded(async (tx) => {
      await tx
        .update(followedPlayers)
        .set({ status: 'withdrawn' })
        .where(eq(followedPlayers.id, HIGH_ID));
      return lockPlayers(tx, [UNKNOWN_ID, HIGH_ID, LOW_ID]);
    });

    expect([...answer]).toStrictEqual([
      [LOW_ID, 'active'],
      [HIGH_ID, 'withdrawn'],
    ]);
  });

  it('[JOU-19] sends no statement and answers an empty map for no player or a malformed identifier', async () => {
    const { statements, answer } = await recorded(async (tx) => [
      await lockPlayers(tx, []),
      await lockPlayers(tx, ['not-a-player']),
    ]);

    expect([statements, answer.map((locked) => [...locked])]).toStrictEqual([[], [[], []]]);
  });

  it('[JOU-19] [CL-JOU-05] locks the player’s row before it reads him', async () => {
    const { statements, answer } = await recorded(async (tx) => requestablePlayer(tx, LOW_ID));

    expect(answer.ok).toBe(true);
    expect(statements[0]).toStrictEqual({ query: lockOf(1), params: [LOW_ID] });
  });

  it('[JOU-19] [CL-JOU-05] judges the player under the share lock of his row: a policy shows it only to a transaction that holds a row lock on the table', async () => {
    // A role under a policy that hides every player from a transaction that holds no row
    // share lock on the table, which every select … for share takes: a read made before the
    // lock would find no player.
    await db.execute(sql`create role lock_watcher`);
    await db.execute(sql`grant usage on schema public to lock_watcher`);
    await db.execute(sql`grant all on all tables in schema public to lock_watcher`);
    await db.execute(sql`grant all on all sequences in schema public to lock_watcher`);
    await db.execute(sql`alter table followed_players enable row level security`);
    await db.execute(
      sql`create policy rows_under_row_lock on followed_players using (exists (select 1 from pg_locks where locktype = 'relation' and relation = 'followed_players'::regclass and mode = 'RowShareLock' and pid = pg_backend_pid() and granted))`,
    );

    const requestable = await db.transaction(async (tx) => {
      await tx.execute(sql`set local role lock_watcher`);
      return requestablePlayer(tx, LOW_ID);
    });

    expect(requestable).toStrictEqual({
      ok: true,
      value: { id: LOW_ID, displayName: LOW_NAME, firstNbaGameOn: null },
    });
  });
});
