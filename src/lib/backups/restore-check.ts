import 'server-only';

import { and, asc, eq, isNull, sql } from 'drizzle-orm';

import { eventTypes, withdrawnEventCounter } from '@/lib/db';

import { schemaKeys } from './archive';

import type { ArchiveTable } from './archive';
import type { Transaction } from '@/lib/db';
import type { SQL } from 'drizzle-orm';

/**
 * A check of a restore's consistency that failed (TRV-53, operations.md §2.5 step 6):
 * a table that holds another number of rows than the manifest gives; rows whose foreign
 * key names no row; a withdrawn-events counter below the backup's; types withdrawn as
 * merged that name no surviving type.
 */
export type FailedCheck =
  | Readonly<{ check: 'rows'; table: string; expected: number; loaded: number }>
  | Readonly<{ check: 'foreign_key'; table: string; columns: readonly string[]; rows: number }>
  | Readonly<{ check: 'counter'; expected: number; counted: number }>
  | Readonly<{ check: 'merged_without_survivor'; types: readonly string[] }>;

/** What the consistency check compares the database with: the archive's tables and rows, and its counter. */
export type CheckedArchive = Readonly<{
  tables: readonly Readonly<{ definition: ArchiveTable; rows: number }>[];
  counts: Readonly<Record<string, number>>;
  withdrawnEventCount: number;
}>;

/** A foreign key of an archived table, its columns beside those they name. */
type ForeignKey = Readonly<{
  table: string;
  columns: readonly string[];
  parent: string;
  parentColumns: readonly string[];
}>;

/** The foreign keys of `tables`, in their order, as the archive reads them from the schema. */
function foreignKeysOf(tables: readonly ArchiveTable[]): readonly ForeignKey[] {
  return tables.flatMap((table) =>
    schemaKeys(table.table).map(({ foreignTable, columns }) => ({
      table: table.name,
      columns: columns.map(([column]) => column),
      parent: foreignTable,
      parentColumns: columns.map(([, foreignColumn]) => foreignColumn),
    })),
  );
}

/** `columns` of the row `row`, as a row value. */
function rowValue(row: string, columns: readonly string[]): SQL {
  return sql`(${sql.join(
    columns.map((column) => sql`${sql.identifier(row)}.${sql.identifier(column)}`),
    sql.raw(', '),
  )})`;
}

/** How many rows of the table of `key` have all its columns filled and name no row of its parent. */
function orphansOf(key: ForeignKey): SQL {
  const child = rowValue('child', key.columns);
  const parent = rowValue('parent', key.parentColumns);
  return sql`select ${key.table}::text as table_name, ${key.columns.join(',')}::text as columns,
      count(*) as rows
    from ${sql.identifier(key.table)} as child
    where ${child} is not null and not exists (
      select from ${sql.identifier(key.parent)} as parent where ${parent} = ${child})`;
}

/** The foreign keys of `tables` that some rows break, which only a load past the triggers can do. */
async function brokenForeignKeys(
  tx: Transaction,
  tables: readonly ArchiveTable[],
): Promise<readonly FailedCheck[]> {
  const counts = foreignKeysOf(tables).map((key) => orphansOf(key));
  const broken = await tx
    .select({
      table: sql<string>`orphans.table_name`,
      columns: sql<string>`orphans.columns`,
      rows: sql<number>`orphans.rows`.mapWith(Number),
    })
    .from(sql`(${sql.join(counts, sql.raw(' union all '))}) as orphans`)
    .where(sql`orphans.rows > 0`)
    .orderBy(sql`orphans.table_name`, sql`orphans.columns`);
  return broken.map(({ table, columns, rows }) => ({
    check: 'foreign_key',
    table,
    columns: columns.split(','),
    rows,
  }));
}

/**
 * The tables of `archive` whose rows `counts` gives another number than the manifest
 * (TRV-53, operations.md §2.5 step 6), in loading order.
 */
export function rowFailures(archive: CheckedArchive): readonly FailedCheck[] {
  return archive.tables.flatMap(({ definition, rows }) => {
    const loaded = archive.counts[definition.name] ?? 0;
    return loaded === rows
      ? []
      : [{ check: 'rows', table: definition.name, expected: rows, loaded } as const];
  });
}

/** The counter, when it counts fewer withdrawn events than the backup did (CL-DSN-08, CL-TRV-06). */
async function counterFailure(tx: Transaction, expected: number): Promise<readonly FailedCheck[]> {
  const [counter] = await tx
    .select({ value: withdrawnEventCounter.value })
    .from(withdrawnEventCounter);
  const counted = counter?.value ?? 0;
  return counted < expected ? [{ check: 'counter', expected, counted }] : [];
}

/** The types withdrawn as merged that name no surviving type, which no row check holds across the two passes. */
async function mergedWithoutSurvivor(tx: Transaction): Promise<readonly FailedCheck[]> {
  const types = await tx
    .select({ id: eventTypes.id })
    .from(eventTypes)
    .where(
      and(eq(eventTypes.withdrawalReasonKind, 'merged_into'), isNull(eventTypes.mergedIntoTypeId)),
    )
    .orderBy(asc(eventTypes.id));
  return types.length === 0
    ? []
    : [{ check: 'merged_without_survivor', types: types.map((type) => type.id) }];
}

/**
 * The consistency check of a restore, run in its transaction after the load and the
 * re-application of the ledger (TRV-53, CL-TRV-06, operations.md §2.5 step 6, §5.1): every
 * table holds the rows its manifest gives; no foreign key of an archived table names a
 * missing row; the withdrawn-events counter counts at least the backup's withdrawn events;
 * every type withdrawn with `merged_into` names its surviving type, a rule that no row
 * check holds across the two passes of the load. Gives each failed check; none when the
 * restore is consistent.
 */
export async function consistencyFailures(
  tx: Transaction,
  archive: CheckedArchive,
): Promise<readonly FailedCheck[]> {
  return [
    ...rowFailures(archive),
    ...(await brokenForeignKeys(
      tx,
      archive.tables.map((table) => table.definition),
    )),
    ...(await counterFailure(tx, archive.withdrawnEventCount)),
    ...(await mergedWithoutSurvivor(tx)),
  ];
}
