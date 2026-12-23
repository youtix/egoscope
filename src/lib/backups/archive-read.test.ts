import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';

import { asc } from 'drizzle-orm';
import { getTableConfig, integer, pgTable } from 'drizzle-orm/pg-core';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { z } from 'zod';

import { createTestDatabase, createTestDatabaseAt, eventTypes, teams } from '@/lib/db';
import { DATABASE_TEST_TIMEOUT_MS, insertEventType } from '@/lib/testing';
import { toEpochMs } from '@/lib/time';

import { archivedTables, archiveEntries, schemaTables } from './archive';
import { openArchive } from './archive-read';
import { catalogEntries, readCatalog } from './catalog-archive';
import { FORMER_TABLES } from './former-tables';
import { clearTables, loadTables } from './restore-load';
import { zip } from './zip';

import type { BackupKind } from './archive';
import type { OpenedArchive } from './archive-read';
import type { ZipEntry } from './zip';
import type { Database } from '@/lib/db';
import type { PgTable } from 'drizzle-orm/pg-core';

// The tables of the build that reads the catalog, which a test makes those of a later version.
vi.mock(import('./archive'), async (importOriginal) => {
  const original = await importOriginal();
  return { ...original, schemaTables: vi.fn(original.schemaTables) };
});

const EXPORTED_AT = toEpochMs(Date.UTC(2026, 10, 25, 9, 30, 12, 345));
const encoder = new TextEncoder();
// Where the fields of the end record and of a central header sit (PKWARE APPNOTE 4.3).
const END_RECORD_BYTES = 22;
const END_DIRECTORY_OFFSET = 16;
const CENTRAL_COMPRESSED_SIZE = 20;
const CENTRAL_LOCAL_OFFSET = 42;
const LOCAL_HEADER_BYTES = 30;
const LOCAL_FILE_HEADER = 0x04_03_4b_50;
// The bytes of a signature.
const SIGNATURE_BYTES = 4;
// One more row than a batch holds, each long enough for the file to inflate in several parts.
const ROWS = 1001;
const PADDING = 'x'.repeat(200);
// An earlier version: the migrations before 0016_expected_game_start_time_tbd, which added a
// column to alert_sheet_expected_games.
const EARLIER = 16;

type Files = readonly (readonly [string, string])[];

// The key of a table's second-pass columns in the manifest.
const SECOND_PASS = 'second_pass_columns';

// The manifest as JSON gives it, its keys in snake case, and its tables.
const manifestShape = z.record(z.string(), z.unknown());
const columnsShape = z.array(z.looseObject({ name: z.string() }));
const tablesShape = z.array(
  z.looseObject({ name: z.string(), rows: z.number(), sha256: z.string(), columns: columnsShape }),
);
type Manifest = z.infer<typeof manifestShape>;
type ManifestTables = z.infer<typeof tablesShape>;
type ManifestColumns = z.infer<typeof columnsShape>;
// A table whose columns only foreign keys declared on the table reference, one of them a key of two columns.
const TABLE_KEYED = 'backtest_request_types';

/** Each of `entries` as text, by name. */
async function textsOf(entries: AsyncIterable<ZipEntry>): Promise<Files> {
  const files: (readonly [string, string])[] = [];
  for await (const entry of entries) {
    const decoder = new TextDecoder();
    let text = '';
    for await (const part of entry.chunks) {
      text += decoder.decode(part, { stream: true });
    }
    files.push([entry.name, text]);
  }
  return files;
}

/** The entries of the archive of `db`, a backup's of `kind` when given, each as text. */
const filesOf = async (db: Database, kind?: BackupKind): Promise<Files> =>
  db.transaction(async (tx) => textsOf(archiveEntries(tx, EXPORTED_AT, kind)));

/** The entries of the backup of `db` taken before a migration, read from its catalog, each as text. */
const filesBeforeMigration = async (db: Database, former = FORMER_TABLES): Promise<Files> =>
  db.transaction(async (tx) => {
    const catalog = await readCatalog(tx, former);
    if (!catalog.ok) {
      throw new Error(`The catalog was refused: ${catalog.error.kind}.`);
    }
    return textsOf(catalogEntries(tx, catalog.value, EXPORTED_AT));
  });

/** The tables of a later version, which declares `table` with the columns `columns`, of which the catalog reads the names alone. */
const laterTables = (table: PgTable, columns: readonly string[]): readonly PgTable[] => {
  const { name } = getTableConfig(table);
  const later = pgTable(
    name,
    Object.fromEntries(columns.map((column) => [column, integer(column)])),
  );
  return schemaTables().map((declared) => (declared === table ? later : declared));
};

/** The names of the columns of `table`, but `dropped`. */
const columnsBut = (table: PgTable, dropped: string): readonly string[] =>
  getTableConfig(table)
    .columns.map((column) => column.name)
    .filter((name) => name !== dropped);

/** The teams and the event types of `db`. */
const rowsOf = async (db: Database) => ({
  teams: await db.select().from(teams).orderBy(asc(teams.id)),
  types: await db.select().from(eventTypes).orderBy(asc(eventTypes.id)),
});

/** `files` packed as a ZIP archive, in their order. */
async function packed(files: Files): Promise<Uint8Array> {
  const entries = files.map(([name, text]) => ({ name, chunks: [encoder.encode(text)] }));
  const parts: Uint8Array[] = [];
  const archive = zip(Readable.from(entries), EXPORTED_AT);
  for await (const part of archive) {
    parts.push(part);
  }
  return Buffer.concat(parts);
}

const manifestOf = (files: Files): Manifest =>
  manifestShape.parse(JSON.parse(files.find(([name]) => name === 'manifest.json')?.[1] ?? '{}'));

/** `files` with the manifest that `change` makes of theirs. */
function withManifest(files: Files, change: (manifest: Manifest) => unknown): Files {
  const manifest = JSON.stringify(change(manifestOf(files)));
  return files.map(([name, text]) => [name, name === 'manifest.json' ? manifest : text] as const);
}

/** `files` with the manifest's `key` set to `value`. */
const withKey = (files: Files, key: string, value: unknown): Files =>
  withManifest(files, (manifest) => ({ ...manifest, [key]: value }));

/** `files` with the manifest's tables those that `change` makes of theirs. */
const withTables = (files: Files, change: (tables: ManifestTables) => unknown): Files =>
  withManifest(files, (manifest) => ({
    ...manifest,
    tables: change(tablesShape.parse(manifest['tables'])),
  }));

/** `files` with the manifest's columns of `table` those that `change` makes of theirs. */
const withColumns = (
  files: Files,
  table: string,
  change: (columns: ManifestColumns) => unknown,
): Files =>
  withTables(files, (tables) =>
    tables.map((listed) =>
      listed.name === table ? { ...listed, columns: change(listed.columns) } : listed,
    ),
  );

/**
 * `files` with the manifest's first column of `table` whose name is not `id` changed by
 * `change`: `abbreviation` of `teams`, a `text` that takes no null, `team_id` of
 * `team_source_refs`, which references `teams.id`, and `backtest_request_id` of
 * `backtest_request_types`, which a foreign key declared on its table references.
 */
const withColumn = (files: Files, table: string, change: Readonly<Record<string, unknown>>) =>
  withColumns(files, table, (columns) => {
    const at = columns.findIndex((column) => column.name !== 'id');
    return columns.map((column, index) => (index === at ? { ...column, ...change } : column));
  });

/** The columns that the manifest of `files` lists for `table`, in its order. */
const columnsIn = (files: Files, table: string): ManifestColumns =>
  tablesShape.parse(manifestOf(files)['tables']).find((entry) => entry.name === table)?.columns ??
  [];

/** What the manifest of `files` says that the column `column` of TABLE_KEYED references. */
const referenceIn = (files: Files, column: string): unknown =>
  columnsIn(files, TABLE_KEYED).find((listed) => listed.name === column)?.['references'];

/** The identity sequences of the manifest of `files`. */
const sequencesOf = (files: Files) =>
  z.record(z.string(), z.number()).parse(manifestOf(files)['identity_sequences']);

/** The archive that `bytes` opens to; the test fails on a refusal. */
async function open(bytes: Uint8Array): Promise<OpenedArchive> {
  const opened = await openArchive(bytes);
  if (!opened.ok) {
    throw new Error(`The archive was refused: ${opened.error.kind}.`);
  }
  return opened.value;
}

/** `files` with `text` as the file of the teams, which the manifest does not describe. */
const withTeamsText = (files: Files, text: string): Files =>
  files.map(([name, content]) => [name, name === 'teams.jsonl' ? text : content] as const);

/** `files` with `text` as the file of the teams, described by the manifest. */
function withTeams(files: Files, text: string): Files {
  const rows = text.split('\n').length - 1;
  const sha256 = createHash('sha256').update(text).digest('hex');
  return withTables(withTeamsText(files, text), (tables) =>
    tables.map((entry) => (entry.name === 'teams' ? { ...entry, rows, sha256 } : entry)),
  );
}

/** The lines of every batch of the teams in `archive`, batch by batch. */
async function teamBatches(archive: OpenedArchive): Promise<readonly (readonly string[])[]> {
  const teamsTable = archive.tables.find((candidate) => candidate.definition.name === 'teams');
  if (teamsTable === undefined) {
    throw new Error('The archive holds no teams.');
  }
  const batches: (readonly string[])[] = [];
  for await (const batch of teamsTable.batches()) {
    batches.push(batch);
  }
  return batches;
}

/** `bytes` with the four bytes at `at` set to the little-endian `value`. */
function patched(bytes: Uint8Array, at: number, value: number): Uint8Array {
  const copy = Uint8Array.from(bytes);
  new DataView(copy.buffer).setUint32(at, value, true);
  return copy;
}

/** Where the first central header of `bytes`, the readme's, starts. */
function firstCentralHeader(bytes: Uint8Array): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return view.getUint32(bytes.byteLength - END_RECORD_BYTES + END_DIRECTORY_OFFSET, true);
}

/**
 * `bytes` whose first entry points at the signature of a local header written just before
 * the end record, which leaves no room for the rest of that header.
 */
function cutLocalHeader(bytes: Uint8Array): Uint8Array {
  const at = bytes.byteLength - END_RECORD_BYTES - SIGNATURE_BYTES;
  const marked = patched(bytes, at, LOCAL_FILE_HEADER);
  return patched(marked, firstCentralHeader(marked) + CENTRAL_LOCAL_OFFSET, at);
}

/** `bytes` with the first byte of the data of `name` set so that its deflate stream is invalid. */
function corrupted(bytes: Uint8Array, name: string): Uint8Array {
  const header = Buffer.from(bytes).indexOf(Buffer.from(name, 'utf8'));
  const copy = Uint8Array.from(bytes);
  // A block of the reserved type 3, which no inflater reads.
  copy[header + name.length] = 0xff;
  return copy;
}

describe('openArchive', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let files: Files;

  beforeEach(async () => {
    const database = await createTestDatabase();
    onTestFinished(database.close);
    await database.db.insert(teams).values([
      { abbreviation: 'ZZQ', name: 'Quietvale Herons' },
      { abbreviation: 'ZNX', name: 'Northgate Lynxes' },
    ]);
    files = await filesOf(database.db);
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[TRV-53] opens a full export: its manifest, and each table of this build in loading order with its rows', async () => {
    const archive = await open(await packed(files));

    expect(archive.manifest).toStrictEqual({
      exportedAt: EXPORTED_AT,
      withdrawnEventCount: 0,
      backupKind: null,
      identitySequences: sequencesOf(files),
    });
    expect(archive.tables.map((table) => table.definition.name)).toStrictEqual(
      archivedTables().map((table) => table.name),
    );
    expect(archive.tables.find((table) => table.definition.name === 'teams')?.rows).toBe(2);
    await expect(teamBatches(archive)).resolves.toStrictEqual([
      [
        '{"id":1,"abbreviation":"ZZQ","name":"Quietvale Herons"}',
        '{"id":2,"abbreviation":"ZNX","name":"Northgate Lynxes"}',
      ],
    ]);
  });

  it('[TRV-53] opens the full export that this build writes, which names the reference of the column of a key declared on its table', async () => {
    const opened = await openArchive(await packed(files));

    expect([
      referenceIn(files, 'backtest_request_id'),
      referenceIn(files, 'sheet_version_number'),
    ]).toStrictEqual(['backtest_requests.id', 'type_sheet_versions.version_number']);
    expect(opened.ok).toBe(true);
  });

  it("[TRV-53] [CL-TRV-04] reads a backup's kind from its manifest", async () => {
    const database = await createTestDatabase();
    onTestFinished(database.close);

    const archive = await open(await packed(await filesOf(database.db, 'before_update')));

    expect(archive.manifest.backupKind).toBe('before_update');
  });

  it("[TRV-53] refuses the backup taken before a migration that changed the columns, whose structure is an earlier version's", async () => {
    const database = await createTestDatabaseAt(EARLIER);
    onTestFinished(database.close);

    const opened = await openArchive(await packed(await filesBeforeMigration(database.db)));

    expect(opened).toStrictEqual({ ok: false, error: { kind: 'foreign_schema' } });
  });

  it.each([
    ['changes no column', () => schemaTables(), ['teams', 'name']],
    [
      'drops a column',
      () => laterTables(teams, columnsBut(teams, 'abbreviation')),
      ['teams', 'abbreviation'],
    ],
    [
      'renames a column',
      () => laterTables(teams, ['id', 'code', 'name']),
      ['teams', 'abbreviation'],
    ],
    [
      'drops a column of the second pass',
      () => laterTables(eventTypes, columnsBut(eventTypes, 'merged_into_type_id')),
      ['event_types', 'merged_into_type_id'],
    ],
    ['drops a table', () => schemaTables().filter((table) => table !== teams), ['teams', 'name']],
  ])(
    '[TRV-53] [TRV-55] [CA-TRV-25] opens and loads, with the version whose structure it holds, the backup that a later version took before a migration that %s',
    async (_what, later, [table = '', last]) => {
      const source = await createTestDatabase();
      onTestFinished(source.close);
      const target = await createTestDatabase();
      onTestFinished(target.close);
      await source.db.insert(teams).values({ abbreviation: 'ZZQ', name: 'Quietvale Herons' });
      const storm = await insertEventType(source.db);
      await insertEventType(source.db, {
        id: 'quiet-surge',
        name: 'Quiet surge',
        status: 'withdrawn',
        withdrawalReasonKind: 'merged_into',
        mergedIntoTypeId: storm.id,
      });
      vi.mocked(schemaTables).mockReturnValueOnce(later());
      const backup = await filesBeforeMigration(source.db, { archived: ['teams'], outside: [] });

      const { tables } = await open(await packed(backup));
      await target.db.transaction(async (tx) => {
        await clearTables(tx, archivedTables());
        await loadTables(tx, tables);
      });

      expect(columnsIn(backup, table).at(-1)?.name).toBe(last);
      const restored = await rowsOf(target.db);
      expect(restored.teams).toStrictEqual([
        { id: 1, abbreviation: 'ZZQ', name: 'Quietvale Herons' },
      ]);
      expect(restored).toStrictEqual(await rowsOf(source.db));
      expect(restored.types.map((type) => type.mergedIntoTypeId)).toContain(storm.id);
    },
  );

  it('[TRV-53] gives the lines of a table in batches of a thousand, whole across the parts of its file', async () => {
    const lines = Array.from(
      { length: ROWS },
      (_, index) => `{"id":${String(index + 1)},"name":"${PADDING}"}`,
    );
    const bytes = await packed(withTeams(files, `${lines.join('\n')}\n`));
    const archive = await open(bytes);

    const batches = await teamBatches(archive);

    expect(batches.map((batch) => batch.length)).toStrictEqual([1000, 1]);
    expect(batches.flat()).toStrictEqual(lines);
  });

  it.each([
    ['bytes shorter than an end record', () => new Uint8Array(END_RECORD_BYTES - 1)],
    ['bytes that end without an end record', () => new Uint8Array(END_RECORD_BYTES)],
  ])('[TRV-53] refuses %s as no archive', async (_what, bytes) => {
    await expect(openArchive(bytes())).resolves.toStrictEqual({
      ok: false,
      error: { kind: 'not_an_archive' },
    });
  });

  it.each([
    ['cut short by a byte', (bytes: Uint8Array) => bytes.subarray(0, -1)],
    [
      'whose directory starts past its end',
      (bytes: Uint8Array) =>
        patched(
          bytes,
          bytes.byteLength - END_RECORD_BYTES + END_DIRECTORY_OFFSET,
          bytes.byteLength,
        ),
    ],
    [
      'whose directory points at no central header',
      (bytes: Uint8Array) =>
        patched(bytes, bytes.byteLength - END_RECORD_BYTES + END_DIRECTORY_OFFSET, 0),
    ],
    [
      'whose entry points at no local header',
      (bytes: Uint8Array) => patched(bytes, firstCentralHeader(bytes) + CENTRAL_LOCAL_OFFSET, 1),
    ],
    [
      'whose entry points at a local header past its end',
      (bytes: Uint8Array) =>
        patched(
          bytes,
          firstCentralHeader(bytes) + CENTRAL_LOCAL_OFFSET,
          bytes.byteLength - LOCAL_HEADER_BYTES + 1,
        ),
    ],
    ['whose entry points at a local header that its end cuts', cutLocalHeader],
    [
      'whose entry runs past its end',
      (bytes: Uint8Array) =>
        patched(bytes, firstCentralHeader(bytes) + CENTRAL_COMPRESSED_SIZE, bytes.byteLength),
    ],
    ['whose manifest does not inflate', (bytes: Uint8Array) => corrupted(bytes, 'manifest.json')],
  ])('[TRV-53] refuses an archive %s as no archive', async (_what, change) => {
    const bytes = change(await packed(files));

    await expect(openArchive(bytes)).resolves.toStrictEqual({
      ok: false,
      error: { kind: 'not_an_archive' },
    });
  });

  it('[TRV-53] refuses an archive without a manifest as no archive', async () => {
    const bytes = await packed(files.filter(([name]) => name !== 'manifest.json'));

    await expect(openArchive(bytes)).resolves.toStrictEqual({
      ok: false,
      error: { kind: 'not_an_archive' },
    });
  });

  it.each([
    [
      'that is not JSON',
      (all: Files) =>
        all.map(([name, text]) => [name, name === 'manifest.json' ? `${text}}` : text] as const),
    ],
    ['of another format', (all: Files) => withKey(all, 'format', 'other-export')],
    ['with a date and no time', (all: Files) => withKey(all, 'exported_at', '2026-11-25')],
    [
      'without the sequence of a table with an identity',
      (all: Files) => withKey(all, 'identity_sequences', { ...sequencesOf(all), teams: undefined }),
    ],
  ])('[TRV-53] refuses a manifest %s', async (_what, change) => {
    const bytes = await packed(change(files));

    await expect(openArchive(bytes)).resolves.toStrictEqual({
      ok: false,
      error: { kind: 'invalid_manifest' },
    });
  });

  it.each([
    ['of another format version', (all: Files) => withKey(all, 'format_version', '1.1')],
    ['with a table fewer', (all: Files) => withTables(all, (tables) => tables.slice(1))],
    ['with a table more', (all: Files) => withTables(all, (tables) => [...tables, tables[0]])],
    [
      'with a column fewer',
      (all: Files) => withColumns(all, 'teams', (columns) => columns.slice(0, -1)),
    ],
    [
      'with a column more',
      (all: Files) =>
        withColumns(all, 'teams', (columns) => [...columns, { ...columns[0], name: 'zone' }]),
    ],
    ['with a column renamed', (all: Files) => withColumn(all, 'teams', { name: 'label' })],
    [
      'with a column of another type',
      (all: Files) => withColumn(all, 'teams', { type: 'varchar' }),
    ],
    ['with a column that takes null', (all: Files) => withColumn(all, 'teams', { nullable: true })],
    [
      'with a reference to another column',
      (all: Files) => withColumn(all, 'team_source_refs', { references: 'teams.abbreviation' }),
    ],
    [
      'with no reference for the column of a key declared on its table',
      (all: Files) => withColumn(all, TABLE_KEYED, { references: null }),
    ],
    [
      'with another reference for the column of a key declared on its table',
      (all: Files) => withColumn(all, TABLE_KEYED, { references: 'backtest_requests.player_id' }),
    ],
    [
      'with a second-pass column fewer',
      (all: Files) =>
        withTables(all, (tables) =>
          tables.map((table) =>
            table.name === 'event_types'
              ? { ...table, [SECOND_PASS]: ['split_from_type_id'] }
              : table,
          ),
        ),
    ],
    [
      "with a table's rows in another file",
      (all: Files) =>
        withTables(all, (tables) =>
          tables.map((table) =>
            table.name === 'teams' ? { ...table, file: 'players.jsonl' } : table,
          ),
        ),
    ],
  ])(
    '[TRV-53] refuses the archive of another version of the application, its manifest %s',
    async (_what, change) => {
      const bytes = await packed(change(files));

      await expect(openArchive(bytes)).resolves.toStrictEqual({
        ok: false,
        error: { kind: 'foreign_schema' },
      });
    },
  );

  it.each([
    [
      'changed, as many lines kept',
      (all: Files) =>
        withTeamsText(
          all,
          (all.find(([name]) => name === 'teams.jsonl')?.[1] ?? '').replace('ZZQ', 'ZZR'),
        ),
    ],
    [
      'with a row fewer than its manifest gives',
      (all: Files) =>
        withTables(all, (tables) =>
          tables.map((table) => (table.name === 'teams' ? { ...table, rows: 3 } : table)),
        ),
    ],
    ['missing', (all: Files) => all.filter(([name]) => name !== 'teams.jsonl')],
  ])(
    "[TRV-53] refuses an archive whose table's file is %s, naming the table",
    async (_what, change) => {
      const bytes = await packed(change(files));

      await expect(openArchive(bytes)).resolves.toStrictEqual({
        ok: false,
        error: { kind: 'changed_file', table: 'teams' },
      });
    },
  );

  it("[TRV-53] refuses an archive whose table's file does not inflate, naming the table", async () => {
    const bytes = corrupted(await packed(files), 'teams.jsonl');

    await expect(openArchive(bytes)).resolves.toStrictEqual({
      ok: false,
      error: { kind: 'changed_file', table: 'teams' },
    });
  });
});
