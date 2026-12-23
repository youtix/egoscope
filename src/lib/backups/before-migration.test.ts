import { createHash } from 'node:crypto';
import path from 'node:path';

import { and, asc, eq, sql } from 'drizzle-orm';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import { z } from 'zod';

import { createFakeBackupStorage } from '@/lib/backup-storage';
import {
  backups,
  createTestDatabase,
  createTestDatabaseAt,
  incidents,
  journalEntries,
  migrationCounts,
  quotaUsage,
} from '@/lib/db';
import { parseServerEnv } from '@/lib/env';
import { DATABASE_TEST_TIMEOUT_MS, setOwnerParam } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { FORMER_TABLES } from './former-tables';

import type { BeforeMigrationOutcome } from './before-migration';
import type { ZipEntry } from './zip';
import type { BackupStorage, FakeBackupStorage } from '@/lib/backup-storage';
import type { Database, MigrationResult, TestDatabase, Transaction } from '@/lib/db';
import type { Secret } from '@/lib/env';
import type { FixedClock } from '@/lib/time';

// Friday 20 November 2026, 08:15:00.250 UTC: the instant of the backup before the update.
const AT = toEpochMs(Date.UTC(2026, 10, 20, 8, 15, 0, 250));
const NAME = 'egoscope-backup-20261120T081500Z-before_update.bin';
const OLDER_NAME = 'egoscope-backup-20261101T040000Z-weekly.bin';
const KEY_TEXT = Buffer.alloc(32, 5).toString('base64');
const MAX_FILE_BYTES = 50_000_000;
const HOUR_MS = 3_600_000;
// The bound of the step's storage calls: ten minutes from its start.
const STEP_TIMEOUT_MS = 600_000;
const CONTEXT = { deadline: toEpochMs(AT + HOUR_MS), signal: new AbortController().signal };
const UNAVAILABLE = { kind: 'unavailable' } as const;
// A migration that lasts eleven minutes, longer than the step's time limit.
const MIGRATION_MS = 660_000;
// An earlier version: the migrations up to 0015_row_checks_and_order_indexes, before
// 0016_expected_game_start_time_tbd added a column to alert_sheet_expected_games.
const EARLIER = 16;
const JOURNAL = readMigrationFiles({ migrationsFolder: path.join(process.cwd(), 'drizzle') });
// The migrations of a database at the structure of this version.
const UP_TO_DATE = { applied: JOURNAL.length, pending: 0, later: 0 };
const SUCCEEDED: MigrationResult = { ok: true };
const MIGRATION_ERROR = { kind: 'migration-failed', reason: '42P07' } as const;
const FAILED: MigrationResult = { ok: false, error: MIGRATION_ERROR };
const namedColumnSchema = z.object({ name: z.string() });
const namedTableSchema = z.object({ name: z.string(), columns: z.array(namedColumnSchema) });
const manifestSchema = z.record(z.string(), z.unknown());
const REPORT = sql`insert into restore_reports (backup_created_at, source_kind, table_counts, players_deleted_again, events_withdrawn_again, ledger_carried_over, older_than_horizon, consistency_check_passed)
  values ('2026-11-15 04:00:00+00', 'backup', '{"events": 12}'::jsonb, 0, 2, true, false, true)`;

/** The backup key that the configuration gives for `text`. */
function keyOf(text: string): Secret {
  const env = parseServerEnv({ BACKUP_ENCRYPTION_KEY: text });
  if (!env.ok || env.env.BACKUP_ENCRYPTION_KEY === undefined) {
    throw new Error('The test key is not a valid backup key.');
  }
  return env.env.BACKUP_ENCRYPTION_KEY;
}

/** The modules of the step, over a configuration whose backup key is `key`, or none. */
async function load(key: string) {
  vi.resetModules();
  vi.stubEnv('BACKUP_ENCRYPTION_KEY', key);
  return {
    step: await import('./before-migration'),
    backup: await import('./backup'),
    catalog: await import('./catalog-archive'),
    encryption: await import('./encryption'),
    prune: await import('./prune'),
  };
}

type Modules = Awaited<ReturnType<typeof load>>;

/** A migration that the test watches, which `work` performs. */
function migrationDouble(work: () => Promise<MigrationResult>) {
  return vi.fn(work);
}

/** A migration that the test watches, which ends with `result`. */
function migrationEnding(result: MigrationResult = SUCCEEDED) {
  return vi.fn<() => Promise<MigrationResult>>().mockResolvedValue(result);
}

/** A migration's work in `storage` and on `clock`: the next deletion keeps its file, then MIGRATION_MS go by. */
async function keepAndWait(storage: FakeBackupStorage, clock: FixedClock): Promise<void> {
  storage.keepNextDeletion();
  clock.advance(MIGRATION_MS);
  await Promise.resolve();
}

/** A backup stored with `registration`, the deadlines of the rotation's deletions and the open causes. */
function storedWith(registration: unknown, deadlines: number[] = [], open: string[] = []) {
  return {
    outcome: { ok: true, value: { backup: 'stored', name: NAME, registration } },
    deadlines,
    open,
  };
}

/** The files that `storage` holds, by name and completeness, once its access is restored. */
async function heldFiles(storage: FakeBackupStorage) {
  storage.setAccess('granted');
  storage.setPrivate(true);
  const listed = await storage.list(CONTEXT);
  return listed.ok ? listed.value.map(({ name, complete }) => ({ name, complete })) : [];
}

/** The bytes of the file named `name` of `storage`. */
async function contentOf(storage: BackupStorage, name: string): Promise<Uint8Array> {
  const listed = await storage.list(CONTEXT);
  const file = listed.ok ? listed.value.find((held) => held.name === name) : undefined;
  const read = await storage.download(file?.id ?? '', CONTEXT);
  if (!read.ok) {
    throw new Error(`The file ${name} cannot be read: ${read.error.kind}.`);
  }
  return new Uint8Array(await new Response(read.value).arrayBuffer());
}

/** The register's rows, oldest first. */
async function registerOf(db: Database) {
  return db
    .select({
      kind: backups.kind,
      status: backups.status,
      startedAt: backups.startedAt,
      objectName: backups.objectName,
    })
    .from(backups)
    .orderBy(asc(backups.id));
}

/** The causes of the open "backup failed" incidents, in order. */
async function openCauses(db: Database): Promise<readonly string[]> {
  const rows = await db
    .select({ cause: incidents.causeKey })
    .from(incidents)
    .where(and(eq(incidents.kind, 'backup_failed'), eq(incidents.status, 'open')))
    .orderBy(asc(incidents.causeKey));
  return rows.map((row) => row.cause);
}

/** The journal's entries, oldest first, by message and run. */
async function journalOf(db: Database) {
  return db
    .select({ messageKey: journalEntries.messageKey, taskRunId: journalEntries.taskRunId })
    .from(journalEntries)
    .orderBy(asc(journalEntries.id));
}

/** The structure of the application's tables and the record of the migrations, as one text. */
async function structureOf(db: Database) {
  const [columns] = await db
    .select({
      text: sql<string>`string_agg(c.relname || '.' || a.attname || ' ' || format_type(a.atttypid, a.atttypmod) || ' ' || a.attnotnull::text, ',' order by c.relname, a.attnum)`,
    })
    .from(
      sql`pg_catalog.pg_attribute a join pg_catalog.pg_class c on c.oid = a.attrelid join pg_catalog.pg_namespace n on n.oid = c.relnamespace`,
    )
    .where(sql`n.nspname = 'public' and c.relkind = 'r' and a.attnum > 0 and not a.attisdropped`);
  const migrations = await db
    .select({ hash: sql<string>`hash` })
    .from(sql`drizzle.__drizzle_migrations`)
    .orderBy(sql`id`);
  return { columns: columns?.text, migrations: migrations.map((row) => row.hash) };
}

/**
 * A database whose structure is the build's, with its last migration no longer recorded, so
 * that one is pending; closed when the test ends, or before by the caller.
 */
async function pendingDatabase(): Promise<TestDatabase> {
  const database = await createTestDatabase();
  onTestFinished(database.close);
  await database.db.execute(
    sql`delete from drizzle.__drizzle_migrations where created_at = (select max(created_at) from drizzle.__drizzle_migrations)`,
  );
  return database;
}

/** The SHA-256 of `bytes`, in hexadecimal. */
function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** The whole text of `entry`. */
async function textOf(entry: ZipEntry): Promise<string> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of entry.chunks) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** The text of the last entry of an archive, its manifest. */
async function manifestText(entries: AsyncIterable<ZipEntry>): Promise<string> {
  let text = '';
  for await (const entry of entries) {
    text = await textOf(entry);
  }
  return text;
}

/** What the manifest `text` says of the backup: its kind, its instant, and whether it holds the column of 0016. */
function manifestFacts(text: string) {
  const manifest = manifestSchema.parse(JSON.parse(text));
  const tables = z.array(namedTableSchema).parse(manifest['tables']);
  const games = tables.find((table) => table.name === 'alert_sheet_expected_games');
  return {
    backupKind: manifest['backup_kind'],
    exportedAt: manifest['exported_at'],
    startTimeTbd: games?.columns.some((column) => column.name === 'is_start_time_tbd'),
  };
}

/**
 * The bytes of the archive that the step stores for `db` at AT, before encryption, and its
 * manifest, both read before the step from the catalog as it stands.
 */
async function expectedArchive(modules: Modules, db: Database) {
  const catalog = await db.transaction(async (tx) =>
    modules.catalog.readCatalog(tx, FORMER_TABLES),
  );
  if (!catalog.ok) {
    throw new Error('The catalog of the earlier structure was refused.');
  }
  const archive = (tx: Transaction) => modules.catalog.catalogEntries(tx, catalog.value, AT);
  return {
    bytes: await modules.backup.packSnapshot(db, AT, archive),
    manifest: await db.transaction(async (tx) => manifestText(archive(tx))),
  };
}

/** Fails when the serialized `outcome` holds the backup key (TRV-64). */
function expectNoSecret(outcome: BeforeMigrationOutcome): void {
  expect(JSON.stringify(outcome)).not.toContain(KEY_TEXT);
}

describe('the step before a migration', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let modules: Modules;

  beforeAll(async () => {
    modules = await load(KEY_TEXT);
  }, DATABASE_TEST_TIMEOUT_MS);

  const run = async (db: Database, storage: BackupStorage, migrate = migrationEnding()) =>
    modules.step.beforeMigration(db, { storage, migrate });

  it('[TRV-55] migrates without a backup when no migration is pending', async () => {
    const database = await createTestDatabase();
    onTestFinished(database.close);
    const fake = createFakeBackupStorage({ maxFileBytes: MAX_FILE_BYTES });
    const migrate = migrationEnding();

    const outcome = await run(database.db, fake, migrate);

    expect(outcome).toStrictEqual({ ok: true, value: { backup: 'not_needed', why: 'up_to_date' } });
    expect(migrate).toHaveBeenCalledOnce();
    await expect(heldFiles(fake)).resolves.toStrictEqual([]);
  });

  it('[TRV-76] reports a migration that fails without a backup, with its code', async () => {
    const database = await createTestDatabase();
    onTestFinished(database.close);

    const outcome = await run(
      database.db,
      createFakeBackupStorage({ maxFileBytes: MAX_FILE_BYTES }),
      migrationEnding(FAILED),
    );

    expect(outcome).toStrictEqual({
      ok: false,
      error: { kind: 'migration_failed', error: MIGRATION_ERROR, backup: null },
    });
  });

  it('[TRV-55] [TRV-76] builds a first installation without a backup, which has no data to back up', async () => {
    const database = await createTestDatabaseAt(0);
    onTestFinished(database.close);
    const fake = createFakeBackupStorage({ maxFileBytes: MAX_FILE_BYTES });

    const outcome = await run(
      database.db,
      fake,
      migrationDouble(async () => {
        await database.migrate();
        return SUCCEEDED;
      }),
    );

    expect(outcome).toStrictEqual({
      ok: true,
      value: { backup: 'not_needed', why: 'first_installation' },
    });
    await expect(migrationCounts(database.db)).resolves.toStrictEqual(UP_TO_DATE);
    await expect(heldFiles(fake)).resolves.toStrictEqual([]);
    await expect(registerOf(database.db)).resolves.toStrictEqual([]);
  });

  it('[CA-TRV-25] [TRV-55] [CL-TRV-19] backs the database up in its earlier structure before migrating, then registers, journals and rotates the backup', async () => {
    onTestFinished(installFakeClock(fixedClock(AT)));
    const database = await createTestDatabaseAt(EARLIER);
    onTestFinished(database.close);
    const { db } = database;
    await db.execute(REPORT);
    await setOwnerParam(db, 'backups.kept', 1);
    const fake = createFakeBackupStorage({ maxFileBytes: MAX_FILE_BYTES });
    await fake.ensureContainer(CONTEXT);
    await fake.upload(OLDER_NAME, new TextEncoder().encode('an older backup'), CONTEXT);
    const expected = await expectedArchive(modules, db);
    const uploads = vi.spyOn(fake, 'upload');
    let atMigration: unknown = null;
    const migrate = migrationDouble(async () => {
      atMigration = await heldFiles(fake);
      await database.migrate();
      return SUCCEEDED;
    });

    const outcome = await run(db, fake, migrate);

    expect({
      outcome,
      atMigration,
      migrations: migrate.mock.calls.length,
      deadlines: uploads.mock.calls.map((call) => call[2].deadline),
    }).toStrictEqual({
      outcome: {
        ok: true,
        value: { backup: 'stored', name: NAME, registration: { written: true, inDoubt: false } },
      },
      atMigration: [
        { name: OLDER_NAME, complete: true },
        { name: NAME, complete: true },
      ],
      migrations: 1,
      deadlines: [AT + STEP_TIMEOUT_MS],
    });
    const decrypted = modules.encryption.decrypt(await contentOf(fake, NAME), keyOf(KEY_TEXT));
    expect(decrypted.ok ? sha256(decrypted.value) : decrypted.error).toBe(sha256(expected.bytes));
    expect(manifestFacts(expected.manifest)).toStrictEqual({
      backupKind: 'before_update',
      exportedAt: '2026-11-20T08:15:00.250Z',
      startTimeTbd: false,
    });
    const register = await registerOf(db);
    const journal = await journalOf(db);
    expect({
      counts: await migrationCounts(db),
      register: register.filter((row) => row.kind === 'before_update'),
      journal: journal.filter((entry) => entry.messageKey === 'backup_stored'),
      files: await heldFiles(fake),
    }).toStrictEqual({
      counts: UP_TO_DATE,
      register: [
        { kind: 'before_update', status: 'done', startedAt: new Date(AT), objectName: NAME },
      ],
      journal: [{ messageKey: 'backup_stored', taskRunId: null }],
      files: [{ name: NAME, complete: true }],
    });
  });

  it('[TRV-55] [CL-TRV-04] [CL-TRV-19] never migrates after a backup that fails: the structure stays, nothing is registered, no file is left half-created, and "backup failed" opens with its cause', async () => {
    onTestFinished(installFakeClock(fixedClock(AT)));
    const { db } = await pendingDatabase();
    const before = await structureOf(db);
    const migrate = migrationEnding();
    const scripts: readonly (readonly [(storage: FakeBackupStorage) => void, string])[] = [
      [(storage) => storage.setAccess('not_configured'), 'missing_token'],
      [(storage) => storage.setAccess('token_expired'), 'missing_token'],
      [(storage) => storage.setPrivate(false), 'storage_not_private'],
      [(storage) => storage.failNext('ensureContainer', UNAVAILABLE), 'storage_unreachable'],
      [(storage) => storage.failNext('checkHealth', UNAVAILABLE), 'storage_unreachable'],
      [(storage) => storage.failNext('upload', UNAVAILABLE), 'upload_failed'],
      [(storage) => storage.interruptNextUpload(), 'upload_failed'],
      [(storage) => storage.failNext('list', UNAVAILABLE), 'storage_unreachable'],
    ];
    const seen: unknown[] = [];
    for (const [script] of scripts) {
      const storage = createFakeBackupStorage({ maxFileBytes: MAX_FILE_BYTES });
      script(storage);
      const outcome = await run(db, storage, migrate);
      expectNoSecret(outcome);
      seen.push({ outcome, files: await heldFiles(storage) });
    }

    // An incident opens once per cause, and stays open: a later failure of the same cause finds it.
    const firstOf = (cause: string) => scripts.findIndex(([, other]) => other === cause);
    expect(seen).toStrictEqual(
      scripts.map(([, cause], index) => ({
        outcome: {
          ok: false,
          error: {
            kind: 'backup_failed',
            cause,
            incident: { state: firstOf(cause) === index ? 'opened' : 'already_open' },
          },
        },
        // A listing that fails after the upload leaves the file complete, which the next rotation registers.
        files: index === scripts.length - 1 ? [{ name: NAME, complete: true }] : [],
      })),
    );
    expect(migrate).not.toHaveBeenCalled();
    const journal = await journalOf(db);
    // The calls before a migration are neither counted nor journaled: the journal holds the openings alone.
    expect({
      structure: await structureOf(db),
      register: await registerOf(db),
      causes: await openCauses(db),
      quotaRows: await db.$count(quotaUsage),
      journal: journal.map((entry) => entry.messageKey),
    }).toStrictEqual({
      structure: before,
      register: [],
      causes: ['missing_token', 'storage_not_private', 'storage_unreachable', 'upload_failed'],
      quotaRows: 0,
      journal: ['incident_opened', 'incident_opened', 'incident_opened', 'incident_opened'],
    });
  });

  it('[TRV-55] [CL-TRV-04] fails with missing_key before any storage call when the backup key is missing', async () => {
    const keyless = await load('');
    const { db } = await pendingDatabase();
    const fake = createFakeBackupStorage({ maxFileBytes: MAX_FILE_BYTES });
    const migrate = migrationEnding();

    const outcome = await keyless.step.beforeMigration(db, { storage: fake, migrate });

    expect(outcome).toStrictEqual({
      ok: false,
      error: { kind: 'backup_failed', cause: 'missing_key', incident: { state: 'opened' } },
    });
    expect(migrate).not.toHaveBeenCalled();
    await expect(heldFiles(fake)).resolves.toStrictEqual([]);
    await expect(openCauses(db)).resolves.toStrictEqual(['missing_key']);
  });

  it('[TRV-55] [CL-TRV-04] reports an incident that the structure refuses to write, and fails all the same', async () => {
    const { db } = await pendingDatabase();
    await db.execute(sql`alter table incidents drop column quota_causes`);
    const fake = createFakeBackupStorage({ maxFileBytes: MAX_FILE_BYTES });
    fake.setAccess('not_configured');
    const migrate = migrationEnding();

    const outcome = await run(db, fake, migrate);

    expectNoSecret(outcome);
    expect(outcome).toStrictEqual({
      ok: false,
      error: {
        kind: 'backup_failed',
        cause: 'missing_token',
        incident: { state: 'not_written', reason: '42703' },
      },
    });
    expect(migrate).not.toHaveBeenCalled();
  });

  it('[TRV-55] [TRV-76] keeps the stored backup when the migration fails, registers nothing, and lets the next rotation register it by its name', async () => {
    onTestFinished(installFakeClock(fixedClock(AT)));
    const database = await createTestDatabaseAt(EARLIER);
    onTestFinished(database.close);
    const { db } = database;
    const fake = createFakeBackupStorage({ maxFileBytes: MAX_FILE_BYTES });

    const outcome = await run(db, fake, migrationEnding(FAILED));
    const register = await registerOf(db);
    await database.migrate();
    await modules.prune.pruneBackups(db, { storage: fake, context: CONTEXT });

    expect({ outcome, register }).toStrictEqual({
      outcome: {
        ok: false,
        error: { kind: 'migration_failed', error: MIGRATION_ERROR, backup: NAME },
      },
      register: [],
    });
    await expect(heldFiles(fake)).resolves.toStrictEqual([{ name: NAME, complete: true }]);
    const registered = await registerOf(db);
    expect(registered.map(({ kind, objectName }) => ({ kind, objectName }))).toStrictEqual([
      { kind: 'before_update', objectName: NAME },
    ]);
  });

  it('[TRV-55] [TRV-64] fails with the code of a database it cannot read, before or while reading the archive, and opens no incident', async () => {
    const { db } = await pendingDatabase();
    const migrate = migrationEnding();
    await db.execute(
      sql`alter table drizzle.__drizzle_migrations rename column created_at to made_at`,
    );
    const atCount = await run(
      db,
      createFakeBackupStorage({ maxFileBytes: MAX_FILE_BYTES }),
      migrate,
    );
    await db.execute(
      sql`alter table drizzle.__drizzle_migrations rename column made_at to created_at`,
    );
    const terminated = Object.assign(new Error('admin'), { code: '57P01' });
    vi.spyOn(db, 'transaction').mockRejectedValueOnce(
      new Error('terminating connection', { cause: terminated }),
    );
    const atCatalog = await run(
      db,
      createFakeBackupStorage({ maxFileBytes: MAX_FILE_BYTES }),
      migrate,
    );
    const fake = createFakeBackupStorage({ maxFileBytes: MAX_FILE_BYTES });
    const health = fake.checkHealth.bind(fake);
    vi.spyOn(fake, 'checkHealth').mockImplementationOnce(async (context) => {
      // Its foreign keys go with it, the rows that referenced it stay.
      await db.execute(sql`drop table restore_reports cascade`);
      return health(context);
    });
    const atArchive = await run(db, fake, migrate);

    expect([atCount, atCatalog, atArchive]).toStrictEqual([
      { ok: false, error: { kind: 'database_unreadable', reason: '42703' } },
      { ok: false, error: { kind: 'database_unreadable', reason: '57P01' } },
      { ok: false, error: { kind: 'database_unreadable', reason: '42P01' } },
    ]);
    for (const outcome of [atCount, atCatalog, atArchive]) {
      expectNoSecret(outcome);
    }
    expect(migrate).not.toHaveBeenCalled();
    await expect(heldFiles(fake)).resolves.toStrictEqual([]);
    await expect(db.$count(incidents)).resolves.toBe(0);
  });

  it('[TRV-55] [CL-TRV-19] fails on a table that no version of the schema classifies, naming it, and opens no incident', async () => {
    const { db } = await pendingDatabase();
    await db.execute(sql`create table hand_made (id integer primary key)`);
    const fake = createFakeBackupStorage({ maxFileBytes: MAX_FILE_BYTES });
    const migrate = migrationEnding();

    const outcome = await run(db, fake, migrate);

    expect(outcome).toStrictEqual({
      ok: false,
      error: { kind: 'unclassified_table', table: 'hand_made' },
    });
    expect(migrate).not.toHaveBeenCalled();
    await expect(db.$count(incidents)).resolves.toBe(0);
    await expect(heldFiles(fake)).resolves.toStrictEqual([]);
  });

  it('[TRV-55] [CL-TRV-04] reports a register row or a rotation that the new structure refuses, or a rotation that leaves the register in doubt, and still succeeds; the rotation is bounded from its own start', async () => {
    const clock = fixedClock(AT);
    onTestFinished(installFakeClock(clock));
    const results: unknown[] = [];
    for (const change of [
      sql`alter table backups drop column size_bytes`,
      sql`drop table quota_usage cascade`,
      null,
    ]) {
      const database = await pendingDatabase();
      await setOwnerParam(database.db, 'backups.kept', 1);
      const fake = createFakeBackupStorage({ maxFileBytes: MAX_FILE_BYTES });
      await fake.ensureContainer(CONTEXT);
      await fake.upload(OLDER_NAME, new TextEncoder().encode('an older backup'), CONTEXT);
      const deletions = vi.spyOn(fake, 'delete');
      const migrate = migrationDouble(async () => {
        // The third keeps the older file through its deletion and outlasts the step's time limit.
        await (change === null ? keepAndWait(fake, clock) : database.db.execute(change));
        return SUCCEEDED;
      });
      const outcome = await run(database.db, fake, migrate);
      const deadlines = deletions.mock.calls.map((call) => call[1].deadline);
      results.push({ outcome, deadlines, open: await openCauses(database.db) });
      // One database open at a time.
      await database.close();
    }

    expect(results).toStrictEqual([
      storedWith({ written: false, step: 'record', reason: '42703' }),
      storedWith({ written: false, step: 'rotation', reason: '42P01' }),
      storedWith(
        { written: true, inDoubt: true },
        [AT + MIGRATION_MS + STEP_TIMEOUT_MS],
        ['verification_failed'],
      ),
    ]);
  });
});
