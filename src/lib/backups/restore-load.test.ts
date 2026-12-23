import { asc, sql } from 'drizzle-orm';
import { integer, jsonb, pgTable, text } from 'drizzle-orm/pg-core';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import {
  accounts,
  createTestDatabase,
  createTestDatabaseAt,
  sequenceCounters,
  taskRuns,
  teams,
  withdrawnEventCounter,
} from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertEventType,
  insertWithdrawnEventCount,
} from '@/lib/testing';
import { toEpochMs } from '@/lib/time';

import { archivedTables, archiveTableOf } from './archive';
import {
  clearTables,
  continueNumbers,
  issuedNumbers,
  loadTables,
  tableCounts,
} from './restore-load';

import type { Database } from '@/lib/db';

const DUE_AT = new Date(toEpochMs(Date.UTC(2026, 10, 30, 9)));

/** The numbers of `pairs` by name, as the database names its tables and counters. */
const named = (...pairs: readonly (readonly [string, number])[]) => Object.fromEntries(pairs);

/** Moves the identity sequence of `table` to `value`, as rows erased since leave it. */
async function issued(db: Database, table: string, value: number): Promise<void> {
  await db.execute(sql`select setval(pg_get_serial_sequence(${table}, 'id'), ${value})`);
}

/** The identifier that the identity sequence of `table` in `db` issues next. */
async function nextId(db: Database, table: string): Promise<number | undefined> {
  const [next] = await db
    .select({ id: sql<number>`nextval(pg_get_serial_sequence(${table}, 'id'))`.mapWith(Number) })
    .from(sql`(select 1) as one`);
  return next?.id;
}

describe('the JSON columns of the archive', () => {
  it('[TRV-53] take no SQL null, which the archive could not tell from the JSON value null', () => {
    const nullable = archivedTables().flatMap(({ name, columns }) =>
      columns
        .filter((column) => column.getSQLType().startsWith('json') && !column.notNull)
        .map((column) => `${name}.${column.name}`),
    );

    expect(
      nullable,
      'The archive writes the SQL null and the JSON value null alike, and a restore loads null as the JSON value in a column that is not nullable. Decide first how the archive writes each of the two in these columns, and how loadTables reads them back.',
    ).toStrictEqual([]);
  });
});

describe('the load of a restore', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    const database = await createTestDatabase();
    onTestFinished(database.close);
    db = database.db;
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[TRV-53] empties every archived table, a self-reference and a merge included, and keeps the account and the ledger', async () => {
    const storm = await insertEventType(db);
    await insertEventType(db, {
      id: 'quiet-surge',
      name: 'Quiet surge',
      status: 'withdrawn',
      withdrawalReasonKind: 'merged_into',
      mergedIntoTypeId: storm.id,
    });
    const [parent] = await db
      .insert(taskRuns)
      .values({ taskKey: 'purge', trigger: 'on_demand', dueAt: DUE_AT })
      .returning({ id: taskRuns.id });
    await db.insert(taskRuns).values({
      taskKey: 'recalculation',
      trigger: 'on_demand',
      dueAt: DUE_AT,
      parentRunId: parent?.id,
    });
    await db.insert(accounts).values({
      passwordHash: 'scrypt$hash',
      passwordStatus: 'chosen',
      initialPasswordFingerprint: 'scrypt$fingerprint',
    });
    await insertWithdrawnEventCount(db, 2);
    const tables = archivedTables();

    const counts = await db.transaction(async (tx) => {
      await clearTables(tx, tables);
      return tableCounts(tx, tables);
    });

    expect(counts).toStrictEqual(Object.fromEntries(tables.map((table) => [table.name, 0])));
    await expect(db.select({ id: accounts.id }).from(accounts)).resolves.toStrictEqual([{ id: 1 }]);
    await expect(
      db.select({ value: withdrawnEventCounter.value }).from(withdrawnEventCounter),
    ).resolves.toStrictEqual([{ value: 2 }]);
  });

  it('[TRV-53] gives the JSON value null to a JSON column that takes no SQL null, and to no other column', async () => {
    const notes = pgTable('notes', {
      id: integer('id').primaryKey(),
      before: jsonb('before').notNull(),
      after: jsonb('after'),
      label: text('label'),
    });
    await db.execute(
      sql`create table notes (id integer primary key, before jsonb not null, after jsonb, label text)`,
    );
    const lines = [
      '{"id":1,"before":null,"after":null,"label":null}',
      '{"id":2,"before":{"limit":null},"after":[null],"label":"null"}',
    ];
    async function* batches() {
      await Promise.resolve();
      yield lines;
    }

    await db.transaction(async (tx) =>
      loadTables(tx, [{ definition: archiveTableOf(notes, []), rows: 2, batches }]),
    );

    await expect(
      db
        .select({
          before: sql`${notes.before}::text`,
          after: sql`${notes.after}::text`,
          label: notes.label,
        })
        .from(notes)
        .orderBy(asc(notes.id)),
    ).resolves.toStrictEqual([
      { before: 'null', after: null, label: null },
      { before: '{"limit": null}', after: '[null]', label: 'null' },
    ]);
  });

  it('[TRV-53] counts the rows of each table', async () => {
    await db.insert(teams).values([
      { abbreviation: 'ZZQ', name: 'Quietvale Herons' },
      { abbreviation: 'ZNX', name: 'Northgate Lynxes' },
    ]);
    const tables = archivedTables().filter((table) =>
      ['event_types', 'teams'].includes(table.name),
    );

    const counts = await db.transaction(async (tx) => tableCounts(tx, tables));

    expect(counts).toStrictEqual(named(['event_types', 0], ['teams', 2]));
  });

  it('[TRV-53] [CL-TRV-06] reads the numbers a database issued: its counters, and its identity sequences, 0 for one that issued none', async () => {
    await db.insert(sequenceCounters).values({ name: 'import_sequence', lastValue: 6 });
    await issued(db, 'teams', 4);

    const numbers = await db.transaction(async (tx) => issuedNumbers(tx));

    expect(numbers.counters).toStrictEqual(named(['import_sequence', 6]));
    expect([numbers.identities['teams'], numbers.identities['backups']]).toStrictEqual([4, 0]);
    expect(Object.keys(numbers.identities)).not.toContain('followed_players');
  });

  it.each([
    [
      'without a table renamed or moved to another schema, nor one whose identifier was renamed',
      [
        sql`alter table teams rename to clubs`,
        sql`alter table backups rename column id to number`,
        sql`create schema former`,
        sql`alter table events set schema former`,
      ],
      { counters: named(['import_sequence', 6]), missing: ['backups', 'events', 'teams'] },
    ],
    [
      'and no counter once their table is dropped',
      [sql`drop table sequence_counters`],
      { counters: {}, missing: [] },
    ],
    [
      'and no counter once their name is renamed',
      [sql`alter table sequence_counters rename column name to label`],
      { counters: {}, missing: [] },
    ],
    [
      'and no counter once their value is renamed',
      [sql`alter table sequence_counters rename column last_value to reached`],
      { counters: {}, missing: [] },
    ],
  ])(
    '[TRV-53] [CL-TRV-06] reads the numbers of a database that another version restructured, %s',
    async (_what, restructure, { counters, missing }) => {
      const all = await db.transaction(async (tx) => issuedNumbers(tx));
      const kept = Object.entries(all.identities).filter(([name]) => !missing.includes(name));
      await db.insert(sequenceCounters).values({ name: 'import_sequence', lastValue: 6 });
      await issued(db, 'imports', 3);
      for (const change of restructure) {
        await db.execute(change);
      }

      await expect(db.transaction(async (tx) => issuedNumbers(tx))).resolves.toStrictEqual({
        counters,
        identities: { ...Object.fromEntries(kept), imports: 3 },
      });
    },
  );

  it('[TRV-53] [CL-TRV-06] reads no number of a database that holds none of the tables', async () => {
    const empty = await createTestDatabaseAt(0);
    onTestFinished(empty.close);

    await expect(empty.db.transaction(async (tx) => issuedNumbers(tx))).resolves.toStrictEqual({
      counters: {},
      identities: {},
    });
  });

  it("[TRV-53] [CL-TRV-06] continues each counter and identity sequence from the largest of the values kept and the backup's", async () => {
    // The counters that the load wrote, the backup's.
    await db.insert(sequenceCounters).values([
      { name: 'import_sequence', lastValue: 8 },
      { name: 'request_reference_2026', lastValue: 9 },
    ]);
    const kept = [
      {
        counters: named(['import_sequence', 3], ['request_reference_2026', 12]),
        identities: { teams: 5, backups: 2 },
      },
      {
        counters: named(['import_sequence', 7], ['request_reference_2025', 1]),
        identities: { teams: 2 },
      },
    ];
    const backup = named(['teams', 4], ['task_runs', 8]);

    await db.transaction(async (tx) => continueNumbers(tx, kept, backup));

    await expect(
      db
        .select({ name: sequenceCounters.name, value: sequenceCounters.lastValue })
        .from(sequenceCounters)
        .orderBy(asc(sequenceCounters.name)),
    ).resolves.toStrictEqual([
      { name: 'import_sequence', value: 8 },
      { name: 'request_reference_2025', value: 1 },
      { name: 'request_reference_2026', value: 12 },
    ]);
    const next = [
      await nextId(db, 'teams'),
      await nextId(db, 'backups'),
      await nextId(db, 'task_runs'),
      await nextId(db, 'imports'),
    ];
    expect(next).toStrictEqual([6, 3, 9, 1]);
  });

  it('[TRV-53] [CL-TRV-06] leaves the counters alone when no database kept any', async () => {
    await db.insert(sequenceCounters).values({ name: 'import_sequence', lastValue: 5 });

    await db.transaction(async (tx) => continueNumbers(tx, [], {}));

    await expect(
      db.select({ value: sequenceCounters.lastValue }).from(sequenceCounters),
    ).resolves.toStrictEqual([{ value: 5 }]);
    await expect(nextId(db, 'teams')).resolves.toBe(1);
  });
});
