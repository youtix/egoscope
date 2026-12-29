import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { sql } from 'drizzle-orm';
import { getTableConfig } from 'drizzle-orm/pg-core';
import { describe, expect, it, onTestFinished } from 'vitest';
import { z } from 'zod';

import { createTestDatabase, createTestDatabaseAt, isOutsideArchive } from '@/lib/db';
import { applyScenarios, DATABASE_TEST_TIMEOUT_MS, scenarios } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { archiveEntries, archiveTableOf, schemaTables } from './archive';
import { ARCHIVED_TYPES, catalogEntries, readCatalog } from './catalog-archive';
import { FORMER_TABLES } from './former-tables';

import type { ArchiveTable } from './archive';
import type { FormerTables } from './former-tables';
import type { ZipEntry } from './zip';
import type { Database } from '@/lib/db';

// Friday 20 November 2026, 08:15 UTC: the instant of the archives, and of the seed.
const AT = toEpochMs(Date.UTC(2026, 10, 20, 8, 15));
// An earlier version: the migrations up to 0015_row_checks_and_order_indexes, before
// 0016_expected_game_start_time_tbd added a column to alert_sheet_expected_games.
const EARLIER = 16;
const META = path.join(process.cwd(), 'drizzle', 'meta');
const EARLIER_SNAPSHOT = '0015_snapshot.json';
// The rows that the archive reads in one page.
const PAGE_SIZE = 1000;
const SNAPSHOT = { isolationLevel: 'repeatable read', accessMode: 'read only' } as const;
// A report of a restore, its JSON nested, with fractions, and both booleans.
const TABLE_COUNTS = {
  events: 12,
  share: 0.375,
  nested: { list: [1.5, -0.00225, { deep: true }] },
};
const REPORT = sql`insert into restore_reports (restored_at, backup_created_at, source_kind, table_counts, players_deleted_again, events_withdrawn_again, ledger_carried_over, older_than_horizon, consistency_check_passed)
  values ('2026-11-16 04:00:00.123456+00', '2026-11-15 04:00:00+00', 'backup', ${JSON.stringify(TABLE_COUNTS)}::jsonb, 0, 2, true, false, true)`;
// The row of REPORT in its file, its keys read in camel case.
const REPORT_ROW = {
  id: 1,
  restoredAt: '2026-11-16T04:00:00.123Z',
  backupCreatedAt: '2026-11-15T04:00:00.000Z',
  sourceKind: 'backup',
  tableCounts: TABLE_COUNTS,
  playersDeletedAgain: 0,
  eventsWithdrawnAgain: 2,
  ledgerCarriedOver: true,
  olderThanHorizon: false,
  consistencyCheckPassed: true,
};

// The manifest, its keys read in camel case (`camelCased`).
const columnSchema = z.object({
  name: z.string(),
  type: z.string(),
  nullable: z.boolean(),
  references: z.string().nullable(),
});
const tableSchema = z.object({
  name: z.string(),
  rows: z.number(),
  columns: z.array(columnSchema),
  secondPassColumns: z.array(z.string()),
});
const manifestSchema = z.object({
  withdrawnEventCount: z.number(),
  backupKind: z.string(),
  tables: z.array(tableSchema),
  identitySequences: z.record(z.string(), z.number()),
});
// A snapshot of drizzle/meta/, of which only its tables and their columns are read.
const snapshotColumnSchema = z.object({ name: z.string(), type: z.string(), notNull: z.boolean() });
const snapshotTableSchema = z.object({
  name: z.string(),
  columns: z.record(z.string(), snapshotColumnSchema),
});
const snapshotSchema = z.object({ tables: z.record(z.string(), snapshotTableSchema) });
const rowSchema = z.record(z.string(), z.unknown());

type ReadEntry = Readonly<{ name: string; text: string }>;
type Manifest = z.infer<typeof manifestSchema>;
type ColumnShape = Readonly<{ name: string; type: string; nullable: boolean }>;
type TableShape = Readonly<{ name: string; columns: readonly ColumnShape[] }>;

/** `value` with every key, at any depth, turned from snake case to camel case. */
function camelCased(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => camelCased(item));
  }
  if (typeof value !== 'object' || value === null) {
    return value;
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key.replaceAll(/_(?<letter>[a-z])/gu, (_match, letter: string) => letter.toUpperCase()),
      camelCased(item),
    ]),
  );
}

function byName(left: Readonly<{ name: string }>, right: Readonly<{ name: string }>): number {
  return left.name.localeCompare(right.name, 'en');
}

/** The whole text of `entry`. */
async function textOf(entry: ZipEntry): Promise<string> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of entry.chunks) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** The entries of an archive, each with its whole text, read in their order. */
async function readAll(entries: AsyncIterable<ZipEntry>): Promise<readonly ReadEntry[]> {
  const read: ReadEntry[] = [];
  for await (const entry of entries) {
    read.push({ name: entry.name, text: await textOf(entry) });
  }
  return read;
}

/** The archive that the catalog of `db` describes, read in one snapshot; a refusal is a failure of the test. */
async function catalogArchive(
  db: Database,
  former: FormerTables = FORMER_TABLES,
): Promise<readonly ReadEntry[]> {
  return db.transaction(async (tx) => {
    const catalog = await readCatalog(tx, former);
    if (!catalog.ok) {
      throw new Error(`The catalog was refused: ${JSON.stringify(catalog.error)}.`);
    }
    return readAll(catalogEntries(tx, catalog.value, AT));
  }, SNAPSHOT);
}

/** The archive that the catalog of `db` describes and the one that the schema writes, read in one snapshot. */
async function bothArchives(db: Database) {
  return db.transaction(async (tx) => {
    const catalog = await readCatalog(tx, FORMER_TABLES);
    if (!catalog.ok) {
      throw new Error(`The catalog was refused: ${JSON.stringify(catalog.error)}.`);
    }
    const fromCatalog = await readAll(catalogEntries(tx, catalog.value, AT));
    return { fromCatalog, fromSchema: await readAll(archiveEntries(tx, AT, 'before_update')) };
  }, SNAPSHOT);
}

/** The refusal of the catalog of `db`, or null when it is archived. */
async function refusalOf(db: Database) {
  const catalog = await db.transaction(async (tx) => readCatalog(tx, FORMER_TABLES), SNAPSHOT);
  return catalog.ok ? null : catalog.error;
}

/** The manifest of the archive `entries`. */
function manifestOf(entries: readonly ReadEntry[]): Manifest {
  const manifest: unknown = JSON.parse(entries.at(-1)?.text ?? '');
  return manifestSchema.parse(camelCased(manifest));
}

/** The rows of the file of `table` in the archive `entries`, their keys read in camel case. */
function rowsOf(entries: readonly ReadEntry[], table: string): readonly Record<string, unknown>[] {
  const text = entries.find((entry) => entry.name === `${table}.jsonl`)?.text ?? '';
  return text
    .split('\n')
    .filter((line) => line !== '')
    .map((line): unknown => JSON.parse(line))
    .map((row) => rowSchema.parse(camelCased(row)));
}

/** The table `table` of the manifest of `entries`. */
function tableOf(entries: readonly ReadEntry[], table: string) {
  return manifestOf(entries).tables.find((listed) => listed.name === table);
}

/** The names of the columns of `table` in the manifest of `entries`. */
function columnNames(entries: readonly ReadEntry[], table: string): readonly string[] {
  return (tableOf(entries, table)?.columns ?? []).map((column) => column.name);
}

/** Where the two archives differ: each entry whose name or text differs, with the first line that does. */
function differences(actual: readonly ReadEntry[], expected: readonly ReadEntry[]) {
  return expected
    .map((entry, index) => ({ entry, other: actual[index] }))
    .filter(({ entry, other }) => other?.name !== entry.name || other.text !== entry.text)
    .map(({ entry, other }) => {
      const lines = entry.text.split('\n');
      const otherLines = (other?.text ?? '').split('\n');
      const at = lines.findIndex((line, lineIndex) => line !== otherLines[lineIndex]);
      return { name: entry.name, actual: otherLines[at], expected: lines[at] };
    });
}

/** The names of the build's tables that the archive keeps out. */
function outsideNames(): ReadonlySet<string> {
  const outside = schemaTables().filter((table) => isOutsideArchive(table));
  return new Set(outside.map((table) => getTableConfig(table).name));
}

/** The snapshot `file` of drizzle/meta/. */
function snapshotOf(file: string) {
  const text = readFileSync(path.join(META, file), 'utf8');
  return snapshotSchema.parse(JSON.parse(text));
}

/** The tables of the snapshot `file` that the archive holds, each with its columns, sorted by name. */
function snapshotShapes(file: string): readonly TableShape[] {
  const outside = outsideNames();
  return Object.values(snapshotOf(file).tables)
    .filter((table) => !outside.has(table.name))
    .map((table) => ({
      name: table.name,
      columns: Object.values(table.columns)
        .map(({ name, type, notNull }) => ({ name, type, nullable: !notNull }))
        .toSorted(byName),
    }))
    .toSorted(byName);
}

/** The tables of `manifest`, each with its columns, sorted by name. */
function manifestShapes(manifest: Manifest): readonly TableShape[] {
  return manifest.tables
    .map((table) => ({
      name: table.name,
      columns: table.columns
        .map(({ name, type, nullable }) => ({ name, type, nullable }))
        .toSorted(byName),
    }))
    .toSorted(byName);
}

/** The column types of the snapshot `file`. */
function columnTypes(file: string): readonly string[] {
  return Object.values(snapshotOf(file).tables).flatMap((table) =>
    Object.values(table.columns).map((column) => column.type),
  );
}

/** Seeds what the scenarios leave aside: every type of value, a long table, a self-reference and the cut of the cycle. */
async function seedEveryKindOfValue(db: Database): Promise<void> {
  await db.execute(REPORT);
  // Three traces of 32 bytes, the first erased: the identity sequence stands past the rows.
  await db.execute(sql`insert into dedup_traces (link_sha256, first_collected_at, article_deleted_at)
    values (decode(repeat('a1', 32), 'hex'), '2026-11-16 04:00:00.000001+00', '2026-11-17 05:00:00+00'),
      (decode(repeat('b2', 32), 'hex'), '2026-11-16 04:00:00.999999+00', '2026-11-17 05:00:00.5+00'),
      (decode(repeat('c3', 32), 'hex'), '2026-11-16 04:00:01+00', '2026-11-17 05:00:01+00')`);
  await db.execute(
    sql`delete from dedup_traces where link_sha256 = decode(repeat('a1', 32), 'hex')`,
  );
  // More rows than a page, with sizes past 2^31.
  await db.execute(sql`insert into database_size_samples (sampled_on, size_bytes)
    select date '1990-01-01' + g, 3000000000 + g from generate_series(0, 1000) as g`);
  // Arrays empty and filled, and empty columns.
  await db.execute(sql`insert into recalculation_jobs (scope, player_ids, event_type_ids, game_ids, cause, recorded_at)
    values ('import', array['0b6f7c1e-3d2a-4c5b-9e8f-1a2b3c4d5e6f']::uuid[], array[]::text[], array[7, 8]::integer[], 'new_cases', '2026-11-16 04:00:00.000001+00'),
      ('import', array[]::uuid[], array['media-storm', 'birthday']::text[], array[]::integer[], 'new_cases', '2026-11-16 04:00:02+00'),
      ('full', null, null, null, 'new_cases', '2026-11-16 04:00:03+00')`);
  // A run and the run it belongs to: a self-reference.
  await db.execute(sql`insert into task_runs (task_key, trigger, due_at, started_at, finished_at, result, pass_id, summary)
    values ('backup', 'scheduled', '2026-11-16 04:00:00.123456+00', '2026-11-16 04:00:01+00', '2026-11-16 04:00:02+00', 'succeeded', '6f1d2c3b-4a5e-4f60-8172-93a4b5c6d7e8', '{"steps": [{"kept": 8, "share": 0.125}], "note": null}')`);
  await db.execute(sql`insert into task_runs (task_key, trigger, due_at, started_at, finished_at, result, parent_run_id, pass_id)
    select 'backup', 'scheduled', '2026-11-16 04:00:03+00', '2026-11-16 04:00:04+00', '2026-11-16 04:00:05+00', 'succeeded', id, pass_id
    from task_runs where pass_id = '6f1d2c3b-4a5e-4f60-8172-93a4b5c6d7e8'`);
  // A request that an incomplete import triggered: the foreign key that the archive cuts.
  await db.execute(sql`update backtest_requests set trigger = 'incomplete_import',
      trigger_import_id = (select id from imports order by id limit 1)
    where id = (select id from backtest_requests where trigger_event_type_id is null order by id limit 1)`);
  await db.execute(sql`insert into withdrawn_event_counter (id, value) values (1, 3)
    on conflict (id) do update set value = 3`);
}

/** What the oracle's seed puts in the archive `entries`, beyond the scenarios' rows. */
function seededFacts(entries: readonly ReadEntry[]) {
  const manifest = manifestOf(entries);
  return {
    backupKind: manifest.backupKind,
    withdrawnEventCount: manifest.withdrawnEventCount,
    tracesSequence: manifest.identitySequences['dedupTraces'],
    traceDigests: rowsOf(entries, 'dedup_traces').map((row) => row['linkSha256']),
    pastOnePage: (tableOf(entries, 'database_size_samples')?.rows ?? 0) > PAGE_SIZE,
    selfReference: rowsOf(entries, 'task_runs').some((row) => row['parentRunId'] !== null),
    cutCycle: rowsOf(entries, 'backtest_requests').some((row) => row['triggerImportId'] !== null),
    events: rowsOf(entries, 'events').length > 0,
  };
}

// The columns of events that two foreign keys hold, its case's key among them, and the
// column that each references: that of its own one-column key, never the case's.
const SHARED_KEY_COLUMNS = [
  { name: 'player_id', references: 'followed_players.id' },
  { name: 'event_type_id', references: 'event_types.id' },
  { name: 'case_id', references: 'cases.id' },
];

// Three tables and how each is keyed: a uuid key without identity, a composite key in its
// declared order, and an identity key.
const KEYED_TABLES = [
  { name: 'followed_players', key: ['id'], identity: undefined },
  { name: 'team_seasons', key: ['team_id', 'season'], identity: undefined },
  { name: 'teams', key: ['id'], identity: 'id' },
];

/** How `table` is keyed: its name, the columns of its primary key and its identity column. */
function keyingOf({ name, key, identity }: ArchiveTable) {
  return { name, key, identity };
}

/** What the manifest of `entries` says each column of SHARED_KEY_COLUMNS references. */
function sharedKeyReferences(entries: readonly ReadEntry[]) {
  const columns = tableOf(entries, 'events')?.columns ?? [];
  return SHARED_KEY_COLUMNS.map(({ name }) => ({
    name,
    references: columns.find((column) => column.name === name)?.references,
  }));
}

describe('the archive read from the catalog', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it("[TRV-55] [TRV-51] [CL-TRV-19] writes, from the catalog of the build's structure, the archive that the schema writes, byte for byte", async () => {
    onTestFinished(installFakeClock(fixedClock(AT)));
    const database = await createTestDatabase();
    onTestFinished(database.close);
    const { db } = database;
    await expect(applyScenarios(db, [...scenarios.keys()])).resolves.toMatchObject({ ok: true });
    await seedEveryKindOfValue(db);

    const { fromCatalog, fromSchema } = await bothArchives(db);

    expect({
      names: fromCatalog.map((entry) => entry.name),
      differences: differences(fromCatalog, fromSchema),
    }).toStrictEqual({ names: fromSchema.map((entry) => entry.name), differences: [] });
    expect(seededFacts(fromCatalog)).toStrictEqual({
      backupKind: 'before_update',
      withdrawnEventCount: 3,
      tracesSequence: 3,
      // A bytea column read through the catalog's own builder, in the one form of rowLine.
      traceDigests: [String.raw`\x${'b2'.repeat(32)}`, String.raw`\x${'c3'.repeat(32)}`],
      pastOnePage: true,
      selfReference: true,
      cutCycle: true,
      events: true,
    });
  });

  it("[TRV-55] [TRV-53] names, for a column of two foreign keys, the reference of the first key that holds it, in the catalog's archive and the schema's", async () => {
    const database = await createTestDatabase();
    onTestFinished(database.close);

    const { fromCatalog, fromSchema } = await bothArchives(database.db);

    expect({
      catalog: sharedKeyReferences(fromCatalog),
      schema: sharedKeyReferences(fromSchema),
    }).toStrictEqual({ catalog: SHARED_KEY_COLUMNS, schema: SHARED_KEY_COLUMNS });
  });

  it('[TRV-51] [TRV-53] keys every table by its primary key, in its declared order, with its identity column, alike from the catalog and from the schema', async () => {
    const database = await createTestDatabase();
    onTestFinished(database.close);

    const catalog = await database.db.transaction(
      async (tx) => readCatalog(tx, FORMER_TABLES),
      SNAPSHOT,
    );
    const fromCatalog = (catalog.ok ? catalog.value.tables : [])
      .map((table) => keyingOf(table))
      .toSorted(byName);
    const fromSchema = schemaTables()
      .filter((table) => !isOutsideArchive(table))
      .map((table) => keyingOf(archiveTableOf(table, [])))
      .toSorted(byName);

    const named = new Set(KEYED_TABLES.map((table) => table.name));
    expect({
      catalog: fromCatalog,
      named: fromSchema.filter((table) => named.has(table.name)),
    }).toStrictEqual({ catalog: fromSchema, named: KEYED_TABLES });
  });

  it('[TRV-55] [CL-TRV-19] archives a database of an earlier version as its structure stands: the tables, columns, types and nullability of its snapshot, and the rows written', async () => {
    const database = await createTestDatabaseAt(EARLIER);
    onTestFinished(database.close);
    await database.db.execute(REPORT);

    const entries = await catalogArchive(database.db);

    const manifest = manifestOf(entries);
    expect(manifestShapes(manifest)).toStrictEqual(snapshotShapes(EARLIER_SNAPSHOT));
    expect(columnNames(entries, 'alert_sheet_expected_games')).not.toContain('is_start_time_tbd');
    expect({
      rows: rowsOf(entries, 'restore_reports'),
      columns: columnNames(entries, 'restore_reports'),
    }).toStrictEqual({
      rows: [REPORT_ROW],
      columns: Object.keys(
        snapshotOf(EARLIER_SNAPSHOT).tables['public.restore_reports']?.columns ?? {},
      ),
    });
    expect({
      withdrawnEventCount: manifest.withdrawnEventCount,
      names: entries.map((entry) => entry.name),
    }).toStrictEqual({
      withdrawnEventCount: 0,
      names: [
        'readme.txt',
        ...manifest.tables.map((table) => `${table.name}.jsonl`),
        'manifest.json',
      ],
    });
  });

  it("[TRV-55] archives a column added by hand after the build's own, with its values, and leaves a dropped column out", async () => {
    const database = await createTestDatabase();
    onTestFinished(database.close);
    const { db } = database;
    await db.execute(REPORT);
    await db.execute(sql`alter table restore_reports add column note_by_hand text`);
    await db.execute(sql`alter table restore_reports drop column older_than_horizon`);
    await db.execute(sql`update restore_reports set note_by_hand = 'kept'`);

    const entries = await catalogArchive(db);

    const kept = Object.entries(REPORT_ROW).filter(([name]) => name !== 'olderThanHorizon');
    expect(rowsOf(entries, 'restore_reports')).toStrictEqual([
      { ...Object.fromEntries(kept), noteByHand: 'kept' },
    ]);
    expect(tableOf(entries, 'restore_reports')?.columns.at(-1)).toStrictEqual({
      name: 'note_by_hand',
      type: 'text',
      nullable: true,
      references: null,
    });
    expect(columnNames(entries, 'restore_reports')).toStrictEqual([
      'id',
      'restored_at',
      'backup_created_at',
      'source_kind',
      'table_counts',
      'players_deleted_again',
      'events_withdrawn_again',
      'ledger_carried_over',
      'consistency_check_passed',
      'note_by_hand',
    ]);
    expect(entries.at(-1)?.text).not.toContain('pg.dropped');
  });

  it("[TRV-55] [CL-TRV-19] writes a column that a migration added after the others in the build's declared place, as the schema's archive does, byte for byte", async () => {
    const database = await createTestDatabase();
    onTestFinished(database.close);
    const { db } = database;
    // Added again, physically last as ADD COLUMN puts it, though the build declares it earlier.
    await db.execute(sql`alter table restore_reports drop column older_than_horizon`);
    await db.execute(
      sql`alter table restore_reports add column older_than_horizon boolean not null default false`,
    );
    await db.execute(REPORT);
    const physical = await db
      .select({ name: sql<string>`attname` })
      .from(sql`pg_catalog.pg_attribute`)
      .where(sql`attrelid = 'restore_reports'::regclass and attnum > 0 and not attisdropped`)
      .orderBy(sql`attnum`);

    const { fromCatalog, fromSchema } = await bothArchives(db);

    expect(physical.at(-1)?.name).toBe('older_than_horizon');
    expect(rowsOf(fromCatalog, 'restore_reports')).toStrictEqual([REPORT_ROW]);
    expect(differences(fromCatalog, fromSchema)).toStrictEqual([]);
  });

  it("[TRV-55] reads the columns and foreign keys of the application's schema alone, never those of a table of the same name in another schema", async () => {
    const database = await createTestDatabase();
    onTestFinished(database.close);
    const { db } = database;
    await db.execute(sql`create schema hand_schema`);
    await db.execute(
      sql`create table hand_schema.restore_reports (amount numeric, team_id integer references public.teams (id))`,
    );
    await db.execute(REPORT);

    const { fromCatalog, fromSchema } = await bothArchives(db);

    expect(differences(fromCatalog, fromSchema)).toStrictEqual([]);
  });

  it('[TRV-51] [TRV-53] [TRV-55] pages a table by its primary key in the order of the key, not of its columns, and writes the columns of a key of several columns in that order', async () => {
    const database = await createTestDatabase();
    onTestFinished(database.close);
    const { db } = database;
    await db.execute(sql`create table hand_pairs (a integer not null, b integer not null, parent_a integer, parent_b integer,
      primary key (b, a), foreign key (parent_b, parent_a) references hand_pairs (b, a))`);
    await db.execute(
      sql`insert into hand_pairs (a, b, parent_a, parent_b) values (1, 2, null, null), (2, 1, 1, 2)`,
    );

    const archived = await catalogArchive(db, { archived: ['hand_pairs'], outside: [] });

    expect({
      rows: rowsOf(archived, 'hand_pairs'),
      table: tableOf(archived, 'hand_pairs'),
    }).toStrictEqual({
      rows: [
        { a: 2, b: 1, parentA: 1, parentB: 2 },
        { a: 1, b: 2, parentA: null, parentB: null },
      ],
      table: {
        name: 'hand_pairs',
        rows: 2,
        columns: [
          { name: 'a', type: 'integer', nullable: false, references: null },
          { name: 'b', type: 'integer', nullable: false, references: null },
          { name: 'parent_a', type: 'integer', nullable: true, references: 'hand_pairs.a' },
          { name: 'parent_b', type: 'integer', nullable: true, references: 'hand_pairs.b' },
        ],
        secondPassColumns: ['parent_b', 'parent_a'],
      },
    });
  });

  it('[TRV-55] [CL-TRV-19] refuses a table created by hand, naming it, archives it once listed as archived, and leaves it out once listed outside', async () => {
    const database = await createTestDatabase();
    onTestFinished(database.close);
    const { db } = database;
    await db.execute(
      sql`create table hand_made (id integer primary key, team_id integer references teams (id), label text not null)`,
    );
    await db.execute(
      sql`insert into hand_made (id, team_id, label) values (2, null, 'second'), (1, null, 'first')`,
    );

    const refused = await refusalOf(db);
    const archived = await catalogArchive(db, { archived: ['hand_made'], outside: [] });
    const outside = await catalogArchive(db, { archived: [], outside: ['hand_made'] });

    expect(refused).toStrictEqual({ kind: 'unclassified_table', table: 'hand_made' });
    expect({
      rows: rowsOf(archived, 'hand_made'),
      table: tableOf(archived, 'hand_made'),
    }).toStrictEqual({
      rows: [
        { id: 1, teamId: null, label: 'first' },
        { id: 2, teamId: null, label: 'second' },
      ],
      table: {
        name: 'hand_made',
        rows: 2,
        columns: [
          { name: 'id', type: 'integer', nullable: false, references: null },
          { name: 'team_id', type: 'integer', nullable: true, references: 'teams.id' },
          { name: 'label', type: 'text', nullable: false, references: null },
        ],
        secondPassColumns: [],
      },
    });
    const names = manifestOf(archived).tables.map((table) => table.name);
    expect(names.indexOf('hand_made')).toBeGreaterThan(names.indexOf('teams'));
    expect(outside.map((entry) => entry.name)).toStrictEqual(
      archived.map((entry) => entry.name).filter((name) => name !== 'hand_made.jsonl'),
    );
  });

  it('[TRV-55] refuses a column of a type that the archive cannot write, naming its table and column', async () => {
    const database = await createTestDatabase();
    onTestFinished(database.close);
    await database.db.execute(sql`alter table restore_reports add column amount numeric`);

    await expect(refusalOf(database.db)).resolves.toStrictEqual({
      kind: 'unmapped_column',
      table: 'restore_reports',
      column: 'amount',
    });
  });

  it('[CL-DSN-08] counts no withdrawn event in a structure without the counter', async () => {
    const database = await createTestDatabase();
    onTestFinished(database.close);
    await database.db.execute(sql`drop table withdrawn_event_counter`);

    const entries = await catalogArchive(database.db);

    expect(manifestOf(entries).withdrawnEventCount).toBe(0);
  });

  it('[TRV-55] writes every column type of every snapshot of drizzle/meta/', () => {
    const files = readdirSync(META).filter((file) => file.endsWith('_snapshot.json'));
    const types = new Set(files.flatMap((file) => columnTypes(file)));

    expect(types).toContain('timestamp with time zone');
    expect([...types].filter((type) => !ARCHIVED_TYPES.includes(type))).toStrictEqual([]);
  });
});
