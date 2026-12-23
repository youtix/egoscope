import 'server-only';

import { createHash } from 'node:crypto';

import { asc, is, sql } from 'drizzle-orm';
import { getTableConfig, PgTable } from 'drizzle-orm/pg-core';

import * as database from '@/lib/db';

import type { ZipEntry } from './zip';
import type { Transaction } from '@/lib/db';
import type { EpochMs } from '@/lib/time';
import type { PgColumn } from 'drizzle-orm/pg-core';

/** A column of a foreign key, and the column it references in the foreign table. */
type KeyColumn = readonly [column: string, foreignColumn: string];

/** A foreign key as the archive reads it: the table it references, and its columns in the key's order. */
export type ArchiveKey = Readonly<{ foreignTable: string; columns: readonly KeyColumn[] }>;

/**
 * A table of the archive: its definition, the tables it must come after, its second-pass
 * columns, the column that each of its columns references, written `<table>.<column>`, the
 * columns of its primary key in the key's order, and its identity column, when it has one.
 */
export type ArchiveTable = Readonly<{
  table: PgTable;
  name: string;
  columns: readonly PgColumn[];
  parents: ReadonlySet<string>;
  secondPass: readonly string[];
  references: ReadonlyMap<string, string>;
  key: readonly string[];
  identity: string | undefined;
}>;

/** What the manifest documents of a column: its name, SQL type, whether it may be empty, the column it references. */
type ColumnDocumentation = Readonly<{
  name: string;
  type: string;
  nullable: boolean;
  references: string | null;
}>;

/** What the manifest says of one exported table, once its file is written. */
type TableEntry = Readonly<{ table: ArchiveTable; rows: number; sha256: string }>;

/** The kind of a backup, a stored value of the register: `weekly`, `manual` or `before_update` (operations.md §1.6). */
export type BackupKind = typeof database.backups.$inferSelect.kind;

/**
 * What an archive is read from: its tables in loading order, its instant, the kind of a
 * backup, and the reading of the withdrawn-events counter, which the manifest carries.
 */
export type ArchiveSource = Readonly<{
  tables: readonly ArchiveTable[];
  exportedAt: EpochMs;
  backupKind: BackupKind | undefined;
  withdrawnEventCount: (tx: Transaction) => Promise<number>;
}>;

const FORMAT = 'egoscope-export';
const FORMAT_VERSION = '1.0';
const README_FILE = 'readme.txt';
const MANIFEST_FILE = 'manifest.json';
const PAGE_SIZE = 1000;
const MANIFEST_INDENT = 2;

// The one foreign key that closes a cycle, cut here so that its table loads first, named
// `<table>.<column>` so that the archive of the schema and that of the catalog share it; the
// self-references are found from the keys. A new cycle joins this list (operations.md §5.1).
const CYCLE_BREAKERS: ReadonlySet<string> = new Set([
  `${getTableConfig(database.backtestRequests).name}.${database.backtestRequests.triggerImportId.name}`,
]);

const README = `Egoscope full export, format ${FORMAT} ${FORMAT_VERSION}

This archive holds all the data of your Egoscope installation, so keep it in a private place:
anyone who reads it reads everything you recorded. An event that you withdraw after this export
stays in it; deleting your earlier exports is then up to you.

It never holds the deployment configuration, the secrets, the account's password data, the
sessions, the login failures, the drafts, the Telegram link codes or the withdrawal ledger. The
number of withdrawn events is in the manifest.

Files
- readme.txt: this text.
- <table>.jsonl: one file per table, in UTF-8, one JSON object per row and per line, one key per
  column. Instants are ISO 8601 strings in UTC with milliseconds, dates are YYYY-MM-DD, JSON
  columns are embedded as JSON, arrays are JSON arrays, numbers use a decimal point, bytes are
  the text \\x followed by their lowercase hexadecimal digits, and an empty column is null.
- manifest.json, the last file: the format and its version, the export instant, the number of
  withdrawn events, then every table in loading order with its file, its number of rows, the
  SHA-256 of its file and its columns (name, type, whether it may be empty, the column it
  references), the kind of a backup (weekly, manual or before_update) when the archive is one,
  and the last value each identity sequence has issued. An archive without it was cut short.

Loading order
Each table comes after every table it references. The columns listed as second_pass_columns are
loaded empty first, then filled once every row exists, in the same transaction.
`;

const encoder = new TextEncoder();

/**
 * The foreign keys of `table` as the schema declares them, its columns' own references
 * before the table's keys, each column by name: the columns of a key that the table
 * declares are Drizzle's copies, never the table's own. The archive orders its tables by
 * them and the restore's consistency check reads them (TRV-51, TRV-53, operations.md §5.1).
 */
export function schemaKeys(table: PgTable): readonly ArchiveKey[] {
  return getTableConfig(table).foreignKeys.map((key) => {
    const { columns, foreignColumns, foreignTable } = key.reference();
    return {
      foreignTable: getTableConfig(foreignTable).name,
      columns: columns.map((column, index): KeyColumn => [
        column.name,
        foreignColumns[index]?.name ?? '',
      ]),
    };
  });
}

/** The column that each column of `keys` references, named by the first key that holds it. */
function referencesOf(keys: readonly ArchiveKey[]): ReadonlyMap<string, string> {
  const references = new Map<string, string>();
  for (const { foreignTable, columns } of keys) {
    for (const [column, foreignColumn] of columns) {
      if (!references.has(column)) {
        references.set(column, `${foreignTable}.${foreignColumn}`);
      }
    }
  }
  return references;
}

/** The bytes of `value` in the one form that the archive writes on every driver: `\x` then lowercase hexadecimal. */
function byteText(value: Uint8Array): string {
  return String.raw`\x${Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString('hex')}`;
}

/**
 * The JSON line of one row of a table, keyed by column name, newline included (TRV-51,
 * TRV-52, operations.md §5.1): instants, which drizzle gives as dates, in ISO 8601 UTC, and
 * every `bytea` value in one form whatever the driver gave, a `Buffer` or a `Uint8Array`:
 * the text `\x` followed by the lowercase hexadecimal of its bytes, which PostgreSQL reads
 * back as the same bytes. The archive of the schema and that of the catalog write every row
 * through it.
 */
export function rowLine(row: Readonly<Record<string, unknown>>): string {
  const values = Object.entries(row).map(([name, value]) => [
    name,
    value instanceof Uint8Array ? byteText(value) : value,
  ]);
  return `${JSON.stringify(Object.fromEntries(values))}\n`;
}

/**
 * The table `table` as the archive reads and loads it, from its foreign keys `keys`: a
 * self-reference and the key of a cycle's cut are loaded in the second pass, every other
 * key's table before it, and a column's reference is that of the first key that holds it;
 * its primary key and identity column are those of its definition (TRV-51, TRV-53, TRV-55,
 * operations.md §5.1).
 */
export function archiveTableOf(table: PgTable, keys: readonly ArchiveKey[]): ArchiveTable {
  const config = getTableConfig(table);
  const parents = new Set<string>();
  const secondPass: string[] = [];
  for (const key of keys) {
    const names = key.columns.map(([column]) => column);
    const isCut = names.some((column) => CYCLE_BREAKERS.has(`${config.name}.${column}`));
    if (isCut || key.foreignTable === config.name) {
      secondPass.push(...names);
    } else {
      parents.add(key.foreignTable);
    }
  }
  const { name, columns } = config;
  return {
    table,
    name,
    columns,
    parents,
    secondPass,
    references: referencesOf(keys),
    key: [
      ...columns.filter((column) => column.primary),
      ...config.primaryKeys.flatMap((key) => key.columns),
    ].map((column) => column.name),
    identity: columns.find((column) => column.generatedIdentity !== undefined)?.name,
  };
}

/**
 * `tables`, each after every table it references among them, in name order within a rank,
 * so that a restore loads them in that order (TRV-51, TRV-53, TRV-55, operations.md §5.1).
 */
export function loadOrder(tables: readonly ArchiveTable[]): readonly ArchiveTable[] {
  const names = new Set(tables.map((table) => table.name));
  const order: ArchiveTable[] = [];
  const placed = new Set<string>();
  let waiting = [...names]
    .toSorted((left, right) => left.localeCompare(right, 'en'))
    .flatMap((name) => tables.filter((table) => table.name === name));
  while (waiting.length > 0) {
    const ready = waiting.filter((table) =>
      [...table.parents].every((parent) => placed.has(parent) || !names.has(parent)),
    );
    if (ready.length === 0) {
      const cycle = waiting.map((table) => table.name).join(', ');
      throw new Error(`These tables reference each other in a cycle: ${cycle}.`);
    }
    for (const table of ready) {
      order.push(table);
      placed.add(table.name);
    }
    waiting = waiting.filter((table) => !placed.has(table.name));
  }
  return order;
}

/**
 * Every table of the build's schema, which `@/lib/db` exports, those kept out of the archive
 * included (TRV-51, TRV-55, CL-TRV-05, CL-DSN-08).
 */
export function schemaTables(): readonly PgTable[] {
  const exported: readonly unknown[] = Object.values(database);
  return exported.filter((value): value is PgTable => is(value, PgTable));
}

/**
 * Every table of the schema that `@/lib/db` exports, except those kept out of the
 * archive, in loading order (TRV-51, TRV-52, CL-TRV-05, CL-DSN-08, operations.md §5.1).
 */
export function archivedTables(): readonly ArchiveTable[] {
  const tables = schemaTables().filter((table) => !database.isOutsideArchive(table));
  return loadOrder(tables.map((table) => archiveTableOf(table, schemaKeys(table))));
}

/** The order in which the pages of `table` are read: its primary key. */
function keyOrder(table: ArchiveTable) {
  return table.key.map((column) => asc(sql.identifier(column)));
}

/**
 * The rows of `table` read a page at a time in `tx`, one line each as `rowLine` writes it.
 * @yields {Readonly<{ text: string; rows: number }>} The lines of each page, and how many.
 */
async function* pagesOf(
  tx: Transaction,
  table: ArchiveTable,
): AsyncGenerator<Readonly<{ text: string; rows: number }>> {
  const fields = Object.fromEntries(table.columns.map((column) => [column.name, column]));
  const order = keyOrder(table);
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const page = await tx
      .select(fields)
      .from(table.table)
      .orderBy(...order)
      .limit(PAGE_SIZE)
      .offset(offset);
    if (page.length > 0) {
      yield { text: page.map((row) => rowLine(row)).join(''), rows: page.length };
    }
    if (page.length < PAGE_SIZE) {
      return;
    }
  }
}

/** The value of the withdrawn-events counter, which the manifest carries (CL-DSN-08). */
async function withdrawnEventCount(tx: Transaction): Promise<number> {
  const [counter] = await tx
    .select({ value: database.withdrawnEventCounter.value })
    .from(database.withdrawnEventCounter);
  return counter?.value ?? 0;
}

/**
 * For each table with an identity column, the last value its sequence has issued, rows
 * erased since included, 0 when it has issued none (operations.md §2.5 step 3, CL-TRV-06).
 */
export async function identitySequences(
  tx: Transaction,
  tables: readonly ArchiveTable[],
): Promise<Readonly<Record<string, number>>> {
  const identities = tables.flatMap(({ name, identity }) =>
    identity === undefined ? [] : [sql`(${name}::text, ${identity}::text)`],
  );
  const sequence = sql`pg_get_serial_sequence(identity.table_name, identity.column_name)::regclass`;
  const rows = await tx
    .select({
      name: sql<string>`identity.table_name`,
      last: sql<number>`coalesce(pg_sequence_last_value(${sequence}), 0)`.mapWith(Number),
    })
    .from(
      sql`(values ${sql.join(identities, sql.raw(', '))}) as identity(table_name, column_name)`,
    );
  return Object.fromEntries(rows.map((row) => [row.name, row.last]));
}

/**
 * What the manifest documents of the columns of `table`, in the schema's order: name, SQL
 * type, whether it may be empty and the column it references (TRV-52, operations.md §5.1).
 */
export function columnsOf(table: ArchiveTable): readonly ColumnDocumentation[] {
  return table.columns.map((column) => ({
    name: column.name,
    type: column.getSQLType(),
    nullable: !column.notNull,
    references: table.references.get(column.name) ?? null,
  }));
}

/** What the manifest says of the table of `entry`, with the documentation of its columns. */
function manifestTable(entry: TableEntry) {
  const { table } = entry;
  const pairs: readonly (readonly [string, unknown])[] = [
    ['name', table.name],
    ['file', `${table.name}.jsonl`],
    ['rows', entry.rows],
    ['sha256', entry.sha256],
    ['columns', columnsOf(table)],
    ['second_pass_columns', table.secondPass],
  ];
  return Object.fromEntries(pairs);
}

/**
 * The manifest of `source`, the archive's last entry, read in `tx` once the files of its
 * tables are written, and `entries` says what each one holds. A caller that skipped a
 * table's file is a bug, which throws instead of giving a manifest without that table.
 */
async function manifest(
  tx: Transaction,
  entries: readonly TableEntry[],
  source: ArchiveSource,
): Promise<ZipEntry> {
  const { tables, exportedAt, backupKind } = source;
  if (entries.length !== tables.length) {
    throw new Error(
      `The manifest expects ${String(tables.length)} tables, but ${String(entries.length)} were read: read every table's file before the manifest.`,
    );
  }
  const pairs: readonly (readonly [string, unknown])[] = [
    ['format', FORMAT],
    ['format_version', FORMAT_VERSION],
    ['exported_at', new Date(exportedAt).toISOString()],
    ['withdrawn_event_count', await source.withdrawnEventCount(tx)],
    ['tables', entries.map((entry) => manifestTable(entry))],
    ...(backupKind === undefined ? [] : [['backup_kind', backupKind] as const]),
    [
      'identity_sequences',
      await identitySequences(
        tx,
        entries.map((entry) => entry.table),
      ),
    ],
  ];
  const content = Object.fromEntries(pairs);
  const text = `${JSON.stringify(content, null, MANIFEST_INDENT)}\n`;
  return { name: MANIFEST_FILE, chunks: [encoder.encode(text)] };
}

/** The entry of `table`, which adds to `entries` what the manifest says of it once read. */
function tableEntry(tx: Transaction, table: ArchiveTable, entries: TableEntry[]): ZipEntry {
  async function* chunks(): AsyncGenerator<Uint8Array<ArrayBuffer>> {
    const hash = createHash('sha256');
    let rows = 0;
    for await (const page of pagesOf(tx, table)) {
      const bytes = encoder.encode(page.text);
      hash.update(bytes);
      rows += page.rows;
      yield bytes;
    }
    entries.push({ table, rows, sha256: hash.digest('hex') });
  }
  return { name: `${table.name}.jsonl`, chunks: chunks() };
}

/**
 * The entries of the archive of `source`, read in `tx`, which the caller opens as one
 * repeatable-read snapshot: the readme, each table's file in loading order, then the
 * manifest (TRV-51, TRV-52, TRV-53, operations.md §5.1). The archive of the schema and that
 * of the catalog, taken before a migration (TRV-55, CL-TRV-19), are both written here.
 * @yields {ZipEntry} The readme, each table's file, then the manifest.
 */
export async function* entriesOf(
  tx: Transaction,
  source: ArchiveSource,
): AsyncGenerator<ZipEntry, void, undefined> {
  const entries: TableEntry[] = [];
  yield { name: README_FILE, chunks: [encoder.encode(README)] };
  for (const table of source.tables) {
    yield tableEntry(tx, table, entries);
  }
  yield await manifest(tx, entries, source);
}

/**
 * The entries of the archive that export, backup and restore share, read in `tx`, which
 * the caller opens as one repeatable-read snapshot (TRV-51, TRV-52, TRV-53): a readme
 * readable without the application, with the warning of TRV-56; one JSON Lines file per
 * table of the schema, those kept out of the archive excepted (CL-TRV-05, CL-DSN-08); and
 * last the manifest, which documents every table and column in loading order with the
 * second-pass columns, the withdrawn-events counter's value and, read after the tables,
 * the last value of each identity sequence (operations.md §5.1, CL-TRV-06). The archive of
 * a backup gives its `backupKind` in the manifest, before those sequences (§5.2, CL-TRV-04).
 * @yields {ZipEntry} The readme, each table's file, then the manifest.
 */
export async function* archiveEntries(
  tx: Transaction,
  exportedAt: EpochMs,
  backupKind?: BackupKind,
): AsyncGenerator<ZipEntry, void, undefined> {
  yield* entriesOf(tx, {
    tables: archivedTables(),
    exportedAt,
    backupKind,
    withdrawnEventCount,
  });
}
