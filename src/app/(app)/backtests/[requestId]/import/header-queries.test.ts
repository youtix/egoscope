import { sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';
import { z } from 'zod';

import { createTestDatabase } from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertEventType,
  insertPlayer,
  insertRequest,
  setOwnerParam,
} from '@/lib/testing';
import { toEpochMs } from '@/lib/time';

import { importHeader } from './header-queries';

import type { ImportHeader } from './header-queries';
import type { Database } from '@/lib/db';
import type { SQL } from 'drizzle-orm';

const AT = toEpochMs(Date.UTC(2026, 10, 23, 9));
const EARLIER = new Date(Date.UTC(2026, 10, 20, 9));
const PLAYER_ID = '0f6c2a4e-8b1d-4c3f-9a7e-5d2b1c0e9f77';

const TABLE = z.object({ name: z.string() });
const LISTED_TABLES = z.object({ rows: z.array(TABLE) });
const READ_ROWS = z.object({ rows: z.array(z.unknown()) });

/** The query of every row of the table `name`, as text. */
function rowsOf(name: string): SQL {
  const table = sql.identifier(name);
  return sql`select ${name}::text as name, row_to_json(t)::text as content from ${table} t`;
}

/** Every row of every table, as text. */
async function everyRow(db: Database): Promise<readonly unknown[]> {
  const listed = await db.execute(
    sql`select table_name as name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE' order by 1`,
  );
  const { rows } = LISTED_TABLES.parse(listed);
  const queries = rows.map(({ name }) => rowsOf(name));
  const union = sql.join(queries, sql` union all `);
  const read = await db.execute(sql`${union} order by 1, 2`);
  return READ_ROWS.parse(read).rows;
}

describe('importHeader', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    const database = await createTestDatabase();
    onTestFinished(database.close);
    db = database.db;
    await insertEventType(db);
    await insertPlayer(db, { overrides: { id: PLAYER_ID, displayName: 'Teodric Vannoy' } });
    await setOwnerParam(db, 'imports.maxPastedTextMegabytes', 3);
    await setOwnerParam(db, 'display.timeZone', 'America/New_York');
  }, DATABASE_TEST_TIMEOUT_MS);

  it.each([
    ['to_do', {}],
    ['imported', { importedAt: EARLIER }],
    ['canceled', { canceledAt: EARLIER }],
  ] as const)(
    '[IHM-28] [IMP-01] [IMP-08] gives the header of a request in the state %s, with its addresses and the settings of the owner',
    async (status, dates) => {
      const request = await insertRequest(db, {
        playerId: PLAYER_ID,
        overrides: { status, ...dates },
      });

      const expected: ImportHeader = {
        reference: 'REQ-2026-0001',
        status,
        path: `/backtests/${String(request.id)}`,
        player: { displayName: 'Teodric Vannoy', path: `/players/${PLAYER_ID}` },
        maxMegabytes: 3,
        timeZone: 'America/New_York',
      };
      await expect(importHeader(db, request.id, AT)).resolves.toStrictEqual(expected);
    },
  );

  it('[CL-IHM-19] gives null for a request that does not exist', async () => {
    const request = await insertRequest(db, { playerId: PLAYER_ID });

    await expect(importHeader(db, request.id + 1, AT)).resolves.toBeNull();
  });

  it('[IMP-03] leaves every table as it was', async () => {
    const request = await insertRequest(db, { playerId: PLAYER_ID });
    const before = await everyRow(db);

    await importHeader(db, request.id, AT);
    await importHeader(db, request.id + 1, AT);

    expect(before).toContainEqual(expect.objectContaining({ name: 'backtest_requests' }));
    await expect(everyRow(db)).resolves.toStrictEqual(before);
  });
});
