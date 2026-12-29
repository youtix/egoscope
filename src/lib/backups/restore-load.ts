import 'server-only';

import { getTableName, sql } from 'drizzle-orm';

import { sequenceCounters } from '@/lib/db';

import { archivedTables, identitySequences } from './archive';

import type { ArchiveTable } from './archive';
import type { ArchivedTable } from './archive-read';
import type { Transaction } from '@/lib/db';
import type { SQL } from 'drizzle-orm';

/**
 * The numbers that a database has issued (operations.md §2.5 step 3): the last value of
 * each row of `sequence_counters`, by name, and of each identity sequence of the archived
 * tables, by table, 0 for one that issued none.
 */
export type IssuedNumbers = Readonly<{
  counters: Readonly<Record<string, number>>;
  identities: Readonly<Record<string, number>>;
}>;

const COMMA = sql.raw(', ');

/** The rows of `table` that the JSON lines `lines` give, as the row source `x`. */
function rowsOf(table: string, lines: readonly string[]): SQL {
  const rows = `[${lines.join(',')}]`;
  return sql`jsonb_populate_recordset(null::${sql.identifier(table)}, ${rows}::jsonb) as x`;
}

/**
 * The value of `column` that the row `x` gives. The archive writes the JSON value null of a
 * `jsonb` column as null, which `jsonb_populate_recordset` reads as the SQL null: in a column
 * that takes none, it is the JSON value, such as that of a quota limit before its first entry
 * (TRV-53).
 */
function loadedValue(column: ArchiveTable['columns'][number]): SQL {
  const value = sql`x.${sql.identifier(column.name)}`;
  return column.notNull && column.getSQLType() === 'jsonb'
    ? sql`coalesce(${value}, 'null'::jsonb)`
    : value;
}

/** The assignments of the second pass of `table`: each of its columns from the row `x`. */
function secondPassOf(table: ArchiveTable): SQL {
  const columns = table.secondPass.map((column) => sql.identifier(column));
  return sql.join(
    columns.map((column) => sql`${column} = x.${column}`),
    COMMA,
  );
}

/** The condition that a row of `table` has the primary key of the row `x`. */
function sameKey(table: ArchiveTable): SQL {
  const keys = table.key.map((column) => sql.identifier(column));
  return sql.join(
    keys.map((key) => sql`${sql.identifier(table.name)}.${key} = x.${key}`),
    sql.raw(' and '),
  );
}

/**
 * Empties every table of `tables`, the archived tables of the target, before a restore
 * loads its own rows (TRV-53, operations.md §2.5 step 3, §5.1): first the columns of
 * the second pass, which close the one cycle and the self-references, then each table
 * after every table that references it, so that no foreign key holds a row back. The
 * tables kept out of the archive, the account, the sessions and the withdrawal ledger,
 * stay; a draft that names a deleted row goes with it, and `eraseAllDrafts` erases the
 * others.
 */
export async function clearTables(tx: Transaction, tables: readonly ArchiveTable[]): Promise<void> {
  const linked = tables.filter((candidate) => candidate.secondPass.length > 0);
  for (const table of linked) {
    const empty = sql.join(
      table.secondPass.map((column) => sql`${sql.identifier(column)} = null`),
      COMMA,
    );
    const filled = sql.join(
      table.secondPass.map((column) => sql`${sql.identifier(column)} is not null`),
      sql.raw(' or '),
    );
    await tx.execute(sql`update ${sql.identifier(table.name)} set ${empty} where ${filled}`);
  }
  for (const table of tables.toReversed()) {
    // Every row of the table goes: the archive brings its own.
    await tx.execute(sql`delete from ${sql.identifier(table.name)}`);
  }
}

/**
 * Loads the rows of every table of `tables` in their order, the manifest's loading order,
 * in the restore's transaction (TRV-53, operations.md §5.1): a first pass inserts each
 * table's rows with their own identifiers, the columns of the second pass left empty, and
 * once every row exists a second pass fills those columns, the one cycle and the four
 * self-references, from the same files.
 */
export async function loadTables(tx: Transaction, tables: readonly ArchivedTable[]): Promise<void> {
  for (const { definition, batches } of tables) {
    const columns = definition.columns.filter(
      (column) => !definition.secondPass.includes(column.name),
    );
    const names = columns.map((column) => sql.identifier(column.name));
    const values = columns.map((column) => loadedValue(column));
    for await (const lines of batches()) {
      await tx.execute(
        sql`insert into ${sql.identifier(definition.name)} (${sql.join(names, COMMA)})
          overriding system value
          select ${sql.join(values, COMMA)} from ${rowsOf(definition.name, lines)}`,
      );
    }
  }
  for (const { definition, batches } of tables) {
    if (definition.secondPass.length === 0) {
      continue;
    }
    const fill = sql`update ${sql.identifier(definition.name)} set ${secondPassOf(definition)}`;
    for await (const lines of batches()) {
      await tx.execute(
        sql`${fill} from ${rowsOf(definition.name, lines)} where ${sameKey(definition)}`,
      );
    }
  }
}

/** The number of rows of each table of `tables`, by name, as `tx` sees them. */
export async function tableCounts(
  tx: Transaction,
  tables: readonly ArchiveTable[],
): Promise<Readonly<Record<string, number>>> {
  const counts = tables.map(
    (table) =>
      sql`select ${table.name}::text as name, count(*) as rows from ${sql.identifier(table.name)}`,
  );
  const rows = await tx
    .select({
      name: sql<string>`counted.name`,
      rows: sql<number>`counted.rows`.mapWith(Number),
    })
    .from(sql`(${sql.join(counts, sql.raw(' union all '))}) as counted`);
  return Object.fromEntries(rows.map((row) => [row.name, row.rows]));
}

/** The columns that the tables of the database of `tx` hold, read from its catalog, each written `<table>.<column>`. */
async function columnsHeld(tx: Transaction): Promise<ReadonlySet<string>> {
  const rows = await tx
    .select({ table: sql<string>`table_name::text`, column: sql<string>`column_name::text` })
    .from(sql`information_schema.columns`)
    .where(sql`table_schema = 'public'`);
  return new Set(rows.map((row) => `${row.table}.${row.column}`));
}

/**
 * The numbers that the database of `tx` has issued: its `sequence_counters` rows and the
 * identity sequences of the archived tables (operations.md §2.5 step 3, CL-TRV-06), read
 * from the target before a restore empties it, and from the previous database. That one may
 * hold the structure of another version, on a return to the version before an update: a table
 * or a column that it lacks gives no number, and the others are read, so that its withdrawal
 * ledger is still carried over.
 */
export async function issuedNumbers(tx: Transaction): Promise<IssuedNumbers> {
  const held = await columnsHeld(tx);
  const { name, lastValue } = sequenceCounters;
  const table = getTableName(sequenceCounters);
  const counters =
    held.has(`${table}.${name.name}`) && held.has(`${table}.${lastValue.name}`)
      ? await tx.select({ name, value: lastValue }).from(sequenceCounters)
      : [];
  const tables = archivedTables().filter(
    (archived) =>
      archived.identity !== undefined && held.has(`${archived.name}.${archived.identity}`),
  );
  return {
    counters: Object.fromEntries(counters.map((counter) => [counter.name, counter.value])),
    identities: tables.length === 0 ? {} : await identitySequences(tx, tables),
  };
}

/** For each name of any of `records`, its largest value among them. */
function largest(records: readonly Readonly<Record<string, number>>[]): Map<string, number> {
  const values = new Map<string, number>();
  const entries = records.flatMap((record) => Object.entries(record));
  for (const [name, value] of entries) {
    values.set(name, Math.max(value, values.get(name) ?? value));
  }
  return values;
}

/**
 * Continues every number after a restore's load, so that none is issued twice (TRV-53,
 * CL-TRV-06, operations.md §2.5 step 3, §3): each `sequence_counters` row from the larger
 * of its loaded value, the backup's, and its value in each of `kept`, the target before
 * the load and the previous database when it is still reachable; each identity sequence
 * of the archived tables from the larger of its value in each of `kept` and the one the
 * manifest records, `backup`. A sequence that issued nothing stays at its start.
 */
export async function continueNumbers(
  tx: Transaction,
  kept: readonly IssuedNumbers[],
  backup: Readonly<Record<string, number>>,
): Promise<void> {
  const counters = [...largest(kept.map((numbers) => numbers.counters))].map(
    ([name, lastValue]) => ({ name, lastValue }),
  );
  if (counters.length > 0) {
    await tx
      .insert(sequenceCounters)
      .values(counters)
      .onConflictDoUpdate({
        target: sequenceCounters.name,
        set: { lastValue: sql`greatest(${sequenceCounters.lastValue}, excluded.last_value)` },
      });
  }
  const identities = archivedTables().flatMap(({ name, identity }) =>
    identity === undefined ? [] : [[name, identity] as const],
  );
  const last = largest([backup, ...kept.map((numbers) => numbers.identities)]);
  const values = identities.map(
    ([table, column]) => sql`(${table}::text, ${column}::text, ${last.get(table) ?? 0}::bigint)`,
  );
  await tx.execute(
    sql`select setval(pg_get_serial_sequence(identity.table_name, identity.column_name),
        greatest(identity.last, 1), identity.last > 0)
      from (values ${sql.join(values, COMMA)}) as identity(table_name, column_name, last)`,
  );
}
