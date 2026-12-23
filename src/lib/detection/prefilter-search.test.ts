import { eq, SQL, sql } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';
import { z } from 'zod';

import { createTestDatabase, followedPlayers, seasons, teams, teamSeasons } from '@/lib/db';
import { setParam } from '@/lib/params';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertPlayer,
  insertUnmappedPlayer,
  leaguePlayerId,
} from '@/lib/testing';

import { searchUnderLock } from './prefilter-search';

import type { Database, Transaction } from '@/lib/db';

const VARGA = leaguePlayerId('p01');
const CASTELL = leaguePlayerId('p02');
const ASHGROVE = leaguePlayerId('p04');
const SEASON = { season: '2025-26', statsSource: 'sportsdataverse_espn' } as const;
const FORMER_SEASON = { ...SEASON, season: '2024-25' } as const;
const LOCK_STATEMENT = 'select pg_advisory_xact_lock(hashtext($1)) ["detection.prefilter"]';
const ADVISORY_LOCKS = sql`select count(*)::int as held from pg_locks where locktype = 'advisory'`;

/** The rows of the result of a raw query. */
const rowsOf = (result: unknown): readonly unknown[] =>
  z.object({ rows: z.array(z.unknown()) }).parse(result).rows;

/**
 * `tx` as it is, with every call that starts a statement noted in `statements`, in order: a
 * raw statement by its text and parameters, any other by the name of the method.
 */
function recordingStatements(tx: Transaction, statements: string[]): Transaction {
  const dialect = new PgDialect();
  return new Proxy(tx, {
    get(target, property) {
      const member: unknown = Reflect.get(target, property, target);
      if (typeof member !== 'function') {
        return member;
      }
      return (...args: readonly unknown[]) => {
        const [first] = args;
        if (property === 'execute' && first instanceof SQL) {
          const { sql: text, params } = dialect.sqlToQuery(first);
          statements.push(`${text} ${JSON.stringify(params)}`);
        } else {
          statements.push(String(property));
        }
        return Reflect.apply(member, target, args) as unknown;
      };
    },
  });
}

describe('searchUnderLock', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  /** Writes a team that plays `season` under `name`, and gives its id. */
  async function team(season: string, name: string): Promise<number> {
    const abbreviation = name.slice(0, 3).toUpperCase();
    const [row] = await db.insert(teams).values({ abbreviation, name }).returning();
    const teamId = row?.id ?? 0;
    await db
      .insert(teamSeasons)
      .values({ teamId, season, name, location: 'Redstone', abbreviation });
    return teamId;
  }

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
    await insertPlayer(db, { source: 'p01' });
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[DET-02] [DET-07] takes the prefilter’s lock before it reads any name, and holds it until the transaction ends', async () => {
    const statements: string[] = [];
    const held: unknown[] = [];
    const searched = await db.transaction(async (tx) => {
      const search = await searchUnderLock(recordingStatements(tx, statements));
      held.push(rowsOf(await tx.execute(ADVISORY_LOCKS)));
      return search.players.map(({ playerId }) => playerId);
    });
    held.push(rowsOf(await db.execute(ADVISORY_LOCKS)));

    expect(searched).toStrictEqual([leaguePlayerId('p01')]);
    expect(statements[0]).toBe(LOCK_STATEMENT);
    expect(statements.slice(1)).toContain('select');
    expect(held).toStrictEqual([[{ held: 1 }], [{ held: 0 }]]);
  });

  it('[DET-04] [CL-DET-29] gives each player the name of the current team his record holds, read on every page of the follow list', async () => {
    await db.insert(seasons).values([FORMER_SEASON, SEASON]);
    const comets = await team(SEASON.season, 'Comets');
    const herons = await team(FORMER_SEASON.season, 'Herons');
    for (const source of ['p02', 'p04', 'p05', 'p06', 'p07', 'p08', 'p09', 'p10'] as const) {
      await insertPlayer(db, { source });
    }
    await insertUnmappedPlayer(db, { displayName: 'Basil Ober' });
    // The eleventh name in order, on the second page of ten.
    const { id: last } = await insertUnmappedPlayer(db, { displayName: 'Zoltan Yarrow' });
    const saved = await db.transaction(async (tx) =>
      setParam(tx, { key: 'display.listPageSize', value: 10, expectedVersion: 0 }),
    );
    for (const [playerId, teamId] of [
      [VARGA, comets],
      [last, comets],
      [CASTELL, herons],
    ] as const) {
      await db
        .update(followedPlayers)
        .set({ currentTeamId: teamId })
        .where(eq(followedPlayers.id, playerId));
    }

    const search = await db.transaction(async (tx) => searchUnderLock(tx));

    const teamOf = new Map(search.players.map(({ playerId, teamName }) => [playerId, teamName]));
    expect(saved.ok).toBe(true);
    expect([
      search.players.length,
      ...[VARGA, last, CASTELL, ASHGROVE].map((id) => teamOf.get(id)),
    ]).toStrictEqual([11, 'Comets', 'Comets', null, null]);
  });
});
