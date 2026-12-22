import 'server-only';

import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  customType,
  date,
  doublePrecision,
  getTableConfig,
  integer,
  jsonb,
  pgTable,
  smallint,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';

import { isOutsideArchive, withdrawnEventCounter } from '@/lib/db';
import { err, ok } from '@/lib/result';

import { archiveTableOf, entriesOf, loadOrder, schemaTables } from './archive';

import type { ArchiveKey, ArchiveTable } from './archive';
import type { FormerTables } from './former-tables';
import type { ZipEntry } from './zip';
import type { Transaction } from '@/lib/db';
import type { Result } from '@/lib/result';
import type { EpochMs } from '@/lib/time';
import type { PgColumnBuilderBase, PgTable } from 'drizzle-orm/pg-core';

// The archive of the backup taken before a migration (TRV-55, CL-TRV-19), read from the
// catalog: the tables and columns that the database has, in the structure of the version that
// still serves, which may be older than this build's schema.

/** Why the catalog cannot be archived: a table that nothing classifies, or a column of a type that the archive cannot write. */
export type CatalogRefusal =
  | Readonly<{ kind: 'unclassified_table'; table: string }>
  | Readonly<{ kind: 'unmapped_column'; table: string; column: string }>;

/** The archive that the catalog describes: its tables in loading order, and the reading of the withdrawn-events counter. */
export type CatalogArchive = Readonly<{
  tables: readonly ArchiveTable[];
  withdrawnEventCount: (tx: Transaction) => Promise<number>;
}>;

/** A column of a table of the catalog, with its position in the primary key, when it is in it. */
type CatalogColumn = Readonly<{
  table: string;
  name: string;
  type: string;
  notNull: boolean;
  isIdentity: boolean;
  keyPosition: number | null;
}>;

/** A column of a foreign key of the catalog, with the column it references. */
type CatalogKeyColumn = Readonly<{
  table: string;
  key: string;
  foreignTable: string;
  column: string;
  foreignColumn: string;
}>;

/** A column builder whose column may be made not null. */
type ColumnBuilder = PgColumnBuilderBase & Readonly<{ notNull: () => PgColumnBuilderBase }>;

// The schema of the application's tables; Drizzle's own migrations live in another.
const TABLE_SCHEMA = 'public';

// A bytea column, read as the schema's own builder reads it (schema/builders.ts).
const bytea = customType<{ data: Uint8Array }>({ dataType: () => 'bytea' });

// Each column type of the schema, as the catalog's format_type writes it, and the builder that
// reads its values as the schema's own does, so that both archives write them alike: the only
// types that the archive writes.
const BUILDERS: ReadonlyMap<string, (name: string) => ColumnBuilder> = new Map<
  string,
  (name: string) => ColumnBuilder
>([
  ['integer', (name) => integer(name)],
  ['smallint', (name) => smallint(name)],
  ['bigint', (name) => bigint(name, { mode: 'number' })],
  ['double precision', (name) => doublePrecision(name)],
  ['boolean', (name) => boolean(name)],
  ['text', (name) => text(name)],
  ['uuid', (name) => uuid(name)],
  ['date', (name) => date(name)],
  ['timestamp with time zone', (name) => timestamp(name, { withTimezone: true })],
  ['jsonb', (name) => jsonb(name)],
  ['bytea', (name) => bytea(name)],
  ['text[]', (name) => text(name).array()],
  ['integer[]', (name) => integer(name).array()],
  ['uuid[]', (name) => uuid(name).array()],
]);

/** The column types that the archive read from the catalog writes, as the catalog writes them (TRV-55). */
export const ARCHIVED_TYPES: readonly string[] = [...BUILDERS.keys()];

/** The names of the tables of the application's schema in the catalog. */
async function tablesOf(tx: Transaction): Promise<readonly string[]> {
  const rows = await tx
    .select({ name: sql<string>`c.relname` })
    .from(sql`pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace`)
    .where(sql`n.nspname = ${TABLE_SCHEMA} and c.relkind = 'r'`)
    .orderBy(sql`c.relname`);
  return rows.map((row) => row.name);
}

/** The columns of those tables, a dropped column left out, each table's in the order of its columns. */
async function columnsOf(tx: Transaction): Promise<readonly CatalogColumn[]> {
  return tx
    .select({
      table: sql<string>`c.relname`,
      name: sql<string>`a.attname`,
      type: sql<string>`format_type(a.atttypid, a.atttypmod)`,
      notNull: sql<boolean>`a.attnotnull`,
      isIdentity: sql<boolean>`a.attidentity <> ''`,
      keyPosition: sql<number | null>`array_position(i.indkey::int2[], a.attnum)`,
    })
    .from(
      sql`pg_catalog.pg_attribute a
        join pg_catalog.pg_class c on c.oid = a.attrelid
        join pg_catalog.pg_namespace n on n.oid = c.relnamespace
        left join pg_catalog.pg_index i on i.indrelid = c.oid and i.indisprimary`,
    )
    .where(
      sql`n.nspname = ${TABLE_SCHEMA} and c.relkind = 'r' and a.attnum > 0 and not a.attisdropped`,
    )
    .orderBy(sql`c.relname`, sql`a.attnum`);
}

/**
 * The columns of the foreign keys of those tables, each key's in its order: a table's
 * one-column keys before those of several columns, then by name, the order in which the
 * schema declares them, its columns' own references before the table's keys.
 */
async function keyColumnsOf(tx: Transaction): Promise<readonly CatalogKeyColumn[]> {
  return tx
    .select({
      table: sql<string>`c.relname`,
      key: sql<string>`con.conname`,
      foreignTable: sql<string>`f.relname`,
      column: sql<string>`a.attname`,
      foreignColumn: sql<string>`fa.attname`,
    })
    .from(
      sql`pg_catalog.pg_constraint con
        join pg_catalog.pg_class c on c.oid = con.conrelid
        join pg_catalog.pg_namespace n on n.oid = c.relnamespace
        join pg_catalog.pg_class f on f.oid = con.confrelid
        cross join lateral unnest(con.conkey, con.confkey) with ordinality as k(attnum, foreign_attnum, position)
        join pg_catalog.pg_attribute a on a.attrelid = con.conrelid and a.attnum = k.attnum
        join pg_catalog.pg_attribute fa on fa.attrelid = con.confrelid and fa.attnum = k.foreign_attnum`,
    )
    .where(sql`con.contype = 'f' and n.nspname = ${TABLE_SCHEMA}`)
    .orderBy(sql`c.relname`, sql`cardinality(con.conkey) > 1`, sql`con.conname`, sql`k.position`);
}

/** The foreign keys of each table, in the order of `rows`. */
function keysByTable(
  rows: readonly CatalogKeyColumn[],
): ReadonlyMap<string, readonly ArchiveKey[]> {
  // A foreign key whose columns are being gathered.
  type GatheredKey = Readonly<{ foreignTable: string; columns: (readonly [string, string])[] }>;
  const tables = new Map<string, Map<string, GatheredKey>>();
  for (const row of rows) {
    const keys = tables.get(row.table) ?? new Map<string, GatheredKey>();
    tables.set(row.table, keys);
    const key = keys.get(row.key) ?? { foreignTable: row.foreignTable, columns: [] };
    keys.set(row.key, key);
    key.columns.push([row.column, row.foreignColumn]);
  }
  return new Map([...tables].map(([table, keys]) => [table, [...keys.values()]]));
}

/**
 * How the archive holds the table `name`: as the build's schema classifies it, or, for a
 * table that the schema no longer declares, as `former` lists it; null when nothing does.
 */
function classify(
  name: string,
  build: ReadonlyMap<string, PgTable>,
  former: FormerTables,
): 'archived' | 'outside' | null {
  const table = build.get(name);
  if (table !== undefined) {
    return isOutsideArchive(table) ? 'outside' : 'archived';
  }
  if (former.archived.includes(name)) {
    return 'archived';
  }
  return former.outside.includes(name) ? 'outside' : null;
}

/** `columns` in the order that `declared`, the build's table, declares them, then the others in the table's order. */
function ordered(
  columns: readonly CatalogColumn[],
  declared: PgTable | undefined,
): readonly CatalogColumn[] {
  const names = declared === undefined ? [] : getTableConfig(declared).columns.map((c) => c.name);
  const rank = (column: CatalogColumn): number => {
    const at = names.indexOf(column.name);
    return at === -1 ? names.length : at;
  };
  return columns.toSorted((left, right) => rank(left) - rank(right));
}

/**
 * The table `name` of the archive, read through a definition built from its `columns` and
 * `keys` as the catalog gives them, or the first column whose type the archive cannot write.
 */
function tableOf(
  name: string,
  columns: readonly CatalogColumn[],
  keys: readonly ArchiveKey[],
): Result<ArchiveTable, CatalogRefusal> {
  const builders: [string, PgColumnBuilderBase][] = [];
  for (const column of columns) {
    const builder = BUILDERS.get(column.type);
    if (builder === undefined) {
      return err({ kind: 'unmapped_column', table: name, column: column.name });
    }
    const built = builder(column.name);
    builders.push([column.name, column.notNull ? built.notNull() : built]);
  }
  const key = columns
    .flatMap((column): readonly (readonly [number, string])[] =>
      column.keyPosition === null ? [] : [[column.keyPosition, column.name]],
    )
    .toSorted(([left], [right]) => left - right)
    .map(([, column]) => column);
  const identity = columns.find((column) => column.isIdentity)?.name;
  const table = pgTable(name, Object.fromEntries(builders));
  return ok({ ...archiveTableOf(table, keys), key, identity });
}

/** What the catalog gives: the names of the tables, their columns and their foreign keys. */
type Catalog = Readonly<{
  names: readonly string[];
  columns: readonly CatalogColumn[];
  keys: ReadonlyMap<string, readonly ArchiveKey[]>;
}>;

/**
 * The tables of `catalog` that the archive holds, in the catalog's order, as the build's
 * schema or `former` classifies them, or the first table or column it refuses.
 */
function archivedTables(
  catalog: Catalog,
  former: FormerTables,
): Result<ArchiveTable[], CatalogRefusal> {
  const build = new Map(schemaTables().map((table) => [getTableConfig(table).name, table]));
  const tables: ArchiveTable[] = [];
  for (const name of catalog.names) {
    const classified = classify(name, build, former);
    if (classified === null) {
      return err({ kind: 'unclassified_table', table: name });
    }
    if (classified === 'outside') {
      continue;
    }
    const ofTable = catalog.columns.filter((column) => column.table === name);
    const table = tableOf(name, ordered(ofTable, build.get(name)), catalog.keys.get(name) ?? []);
    if (!table.ok) {
      return table;
    }
    tables.push(table.value);
  }
  return ok(tables);
}

/**
 * The reading of the withdrawn-events counter, by its name, once the catalog shows its table
 * and column, and 0 when it has no row; 0 before the structure has it (CL-DSN-08).
 */
function counterOf(columns: readonly CatalogColumn[]): (tx: Transaction) => Promise<number> {
  const table = getTableConfig(withdrawnEventCounter).name;
  const column = withdrawnEventCounter.value.name;
  const hasCounter = columns.some(
    (candidate) => candidate.table === table && candidate.name === column,
  );
  return async (tx) => {
    if (!hasCounter) {
      return 0;
    }
    const [counter] = await tx
      .select({ value: sql<number>`${sql.identifier(column)}`.mapWith(Number) })
      .from(sql`${sql.identifier(table)}`);
    return counter?.value ?? 0;
  };
}

/**
 * The archive that the catalog of `tx` describes, the structure of the version that serves,
 * read before a migration changes it (TRV-55, CL-TRV-19, operations.md §5.1): every table of
 * the application's schema that the build archives, or that `former` lists as archived, with
 * its columns, the build's own in its order, then the others; its foreign keys; its primary
 * key; and its identity column. A table that neither classifies, or a column of a type outside
 * `ARCHIVED_TYPES`, refuses it, naming them.
 */
export async function readCatalog(
  tx: Transaction,
  former: FormerTables,
): Promise<Result<CatalogArchive, CatalogRefusal>> {
  const names = await tablesOf(tx);
  const columns = await columnsOf(tx);
  const keys = keysByTable(await keyColumnsOf(tx));
  const tables = archivedTables({ names, columns, keys }, former);
  return tables.ok
    ? ok({ tables: loadOrder(tables.value), withdrawnEventCount: counterOf(columns) })
    : tables;
}

/**
 * The entries of the archive of `archive`, read in `tx`, which the caller opens as one
 * repeatable-read snapshot: the archive of a backup of the kind `before_update`, in the format
 * of every archive (TRV-55, operations.md §5.1, §5.2).
 */
export function catalogEntries(
  tx: Transaction,
  archive: CatalogArchive,
  exportedAt: EpochMs,
): AsyncIterable<ZipEntry> {
  return entriesOf(tx, { ...archive, exportedAt, backupKind: 'before_update' });
}
