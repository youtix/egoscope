import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { sql } from 'drizzle-orm';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import type { Database } from './types';

/** A local port where nothing listens: connecting to it is refused at once. */
async function closedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  await new Promise((resolve) => server.close(resolve));
  return typeof address === 'object' && address !== null ? address.port : 0;
}

const urlOf = (port: number): string =>
  `postgresql://app@127.0.0.1:${String(port)}/egoscope?sslmode=verify-full`;

/**
 * The connection string of a local server in the place of Postgres that turns
 * down the request for TLS, so that a client fails on it another way than on a
 * closed port.
 */
async function serverWithoutTls(): Promise<string> {
  const server = createServer((socket) => {
    socket.once('data', () => socket.end('N'));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  onTestFinished(() => {
    server.close();
  });
  const address = server.address();
  return urlOf(typeof address === 'object' && address !== null ? address.port : 0);
}

// Where every copy of the db module keeps the databases that the process opened.
const OPENED_DATABASES = Symbol.for('egoscope.db.opened-databases');

// The values that a Lot 1 deployment requires besides its database
// (accounts-and-keys sheet), all made up.
const REST_OF_DEPLOYMENT = {
  APP_BASE_URL: 'https://egoscope.example.invalid',
  CRON_SECRET: 'k'.repeat(43),
  INITIAL_PASSWORD: 'p'.repeat(12),
  FINGERPRINT_KEY: 'k'.repeat(43),
};

/** Plays a production deployment: every value that it requires, those of its database aside. */
function onProduction(): void {
  vi.stubEnv('VERCEL_ENV', 'production');
  for (const [name, value] of Object.entries(REST_OF_DEPLOYMENT)) {
    vi.stubEnv(name, value);
  }
}

/** An empty project root of its own as the working directory, and its drizzle/ folder. */
function projectFolder(): string {
  const folder = mkdtempSync(path.join(tmpdir(), 'egoscope-deploy-'));
  vi.spyOn(process, 'cwd').mockReturnValue(folder);
  onTestFinished(() => {
    rmSync(folder, { recursive: true, force: true });
  });
  return path.join(folder, 'drizzle');
}

/** A project root of its own whose one migration runs `statement`, as drizzle-kit writes it. */
function projectWith(statement: string): void {
  const migrations = projectFolder();
  mkdirSync(path.join(migrations, 'meta'), { recursive: true });
  writeFileSync(path.join(migrations, '0000_probe.sql'), statement);
  const entry = { idx: 0, version: '7', when: 1, tag: '0000_probe', breakpoints: true };
  writeFileSync(
    path.join(migrations, 'meta', '_journal.json'),
    JSON.stringify({ version: '7', dialect: 'postgresql', entries: [entry] }),
  );
}

// The minute of DATABASE_TEST_TIMEOUT_MS, kept here because this file loads the database module afresh
// after vi.resetModules() and a static import of ./test-database would load it ahead of that reset.
const DATABASE_TEST_TIMEOUT_MS = 60_000;

describe('migrateDatabase', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  beforeEach(() => {
    // Each test is a fresh process: its modules load again, reading the
    // environment, and it has opened no database yet.
    vi.resetModules();
    vi.stubGlobal(OPENED_DATABASES, undefined);
  });

  it('[TRV-76] migrates through the direct connection string, never the pooled one', async () => {
    onProduction();
    vi.stubEnv('DATABASE_URL', urlOf(await closedPort()));
    vi.stubEnv('DATABASE_URL_UNPOOLED', await serverWithoutTls());
    const { migrateDatabase } = await import('./migrate-database');

    await expect(migrateDatabase()).resolves.toStrictEqual({
      ok: false,
      error: {
        kind: 'migration-failed',
        reason: 'Error: The server does not support SSL connections',
      },
    });
  });

  it('[TRV-64] reports a connection that fails by its code, never by the host and port it names', async () => {
    const url = urlOf(await closedPort());
    onProduction();
    vi.stubEnv('DATABASE_URL', url);
    vi.stubEnv('DATABASE_URL_UNPOOLED', url);
    const { migrateDatabase } = await import('./migrate-database');

    await expect(migrateDatabase()).resolves.toStrictEqual({
      ok: false,
      error: { kind: 'migration-failed', reason: 'ECONNREFUSED' },
    });
  });

  it('[TRV-76] reports the database not configured on Vercel without a URL', async () => {
    onProduction();
    const { migrateDatabase } = await import('./migrate-database');

    await expect(migrateDatabase()).resolves.toStrictEqual({
      ok: false,
      error: { kind: 'database-not-configured' },
    });
  });

  it('[TRV-76] reports the database not configured without the direct URL', async () => {
    onProduction();
    vi.stubEnv('DATABASE_URL', urlOf(await closedPort()));
    const { migrateDatabase } = await import('./migrate-database');

    await expect(migrateDatabase()).resolves.toStrictEqual({
      ok: false,
      error: { kind: 'database-not-configured' },
    });
  });

  it('[TRV-76] fails, before connecting, when the migrations are missing', async () => {
    projectFolder();
    onProduction();
    vi.stubEnv('DATABASE_URL', urlOf(await closedPort()));
    vi.stubEnv('DATABASE_URL_UNPOOLED', urlOf(await closedPort()));
    const { migrateDatabase } = await import('./migrate-database');

    await expect(migrateDatabase()).resolves.toStrictEqual({
      ok: false,
      error: { kind: 'migration-failed', reason: "Error: Can't find meta/_journal.json file" },
    });
  });

  it('[TRV-76] brings PGlite up to date outside Vercel', async () => {
    vi.stubEnv('NODE_ENV', 'test');
    const { migrateDatabase } = await import('./migrate-database');

    await expect(migrateDatabase()).resolves.toStrictEqual({ ok: true });
  });

  it('[TRV-76] reports a migration that fails, with the SQLSTATE that Postgres gives', async () => {
    projectWith('SELECT * FROM "missing";');
    vi.stubEnv('NODE_ENV', 'test');
    const { migrateDatabase } = await import('./migrate-database');

    await expect(migrateDatabase()).resolves.toStrictEqual({
      ok: false,
      error: { kind: 'migration-failed', reason: '42P01' },
    });
  });
});

// The migrations of the project, read where the deploy step reads them.
const JOURNAL = readMigrationFiles({ migrationsFolder: path.join(process.cwd(), 'drizzle') });
// A database at an earlier structure: the first ten migrations applied.
const EARLIER = 10;

/** The schemas named `drizzle` in the database `db`: Drizzle's migrations keep their record there. */
async function migrationSchemas(db: Database): Promise<number> {
  return db.$count(sql`pg_catalog.pg_namespace`, sql`nspname = 'drizzle'`);
}

describe('migrationCounts', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[TRV-55] [TRV-76] counts every migration of the journal applied and none pending on an up-to-date database', async () => {
    const { createTestDatabase } = await import('./test-database');
    const { migrationCounts } = await import('./migrate-database');
    const database = await createTestDatabase();
    onTestFinished(database.close);

    await expect(migrationCounts(database.db)).resolves.toStrictEqual({
      applied: JOURNAL.length,
      pending: 0,
      later: 0,
    });
  });

  it('[TRV-55] [TRV-76] counts the migrations that an earlier version applied, and the others pending, in a transaction too', async () => {
    const { createTestDatabaseAt } = await import('./test-database-at');
    const { migrationCounts } = await import('./migrate-database');
    const database = await createTestDatabaseAt(EARLIER);
    onTestFinished(database.close);
    const expected = { applied: EARLIER, pending: JOURNAL.length - EARLIER, later: 0 };

    await expect(migrationCounts(database.db)).resolves.toStrictEqual(expected);
    await expect(database.db.transaction(async (tx) => migrationCounts(tx))).resolves.toStrictEqual(
      expected,
    );
  });

  it('[TRV-55] counts none applied and every migration pending once the record of the migrations is emptied by hand', async () => {
    const { createTestDatabase } = await import('./test-database');
    const { migrationCounts } = await import('./migrate-database');
    const database = await createTestDatabase();
    onTestFinished(database.close);
    await database.db.execute(sql`delete from drizzle.__drizzle_migrations`);

    await expect(migrationCounts(database.db)).resolves.toStrictEqual({
      applied: 0,
      pending: JOURNAL.length,
      later: 0,
    });
  });

  it('[TRV-55] counts none applied without the schema of the migrations, and never creates it', async () => {
    const { createTestDatabase } = await import('./test-database');
    const { migrationCounts } = await import('./migrate-database');
    const database = await createTestDatabase();
    onTestFinished(database.close);
    await database.db.execute(sql`drop schema drizzle cascade`);

    await expect(migrationCounts(database.db)).resolves.toStrictEqual({
      applied: 0,
      pending: JOURNAL.length,
      later: 0,
    });
    await expect(migrationSchemas(database.db)).resolves.toBe(0);
  });

  it('[TRV-53] [TRV-55] counts the migrations that a later version applied after the last one of the journal, and none pending', async () => {
    const { createTestDatabase } = await import('./test-database');
    const { migrationCounts } = await import('./migrate-database');
    const database = await createTestDatabase();
    onTestFinished(database.close);
    const last = JOURNAL.at(-1)?.folderMillis ?? 0;
    await database.db.execute(
      sql`insert into drizzle.__drizzle_migrations (hash, created_at)
        values ('later', ${last + 1}), ('latest', ${last + 2})`,
    );

    await expect(migrationCounts(database.db)).resolves.toStrictEqual({
      applied: JOURNAL.length + 2,
      pending: 0,
      later: 2,
    });
  });

  it('[TRV-55] counts pending only a migration later than the last one applied, as Drizzle applies them', async () => {
    const { createTestDatabase } = await import('./test-database');
    const { migrationCounts } = await import('./migrate-database');
    const database = await createTestDatabase();
    onTestFinished(database.close);
    const last = JOURNAL.at(-1)?.folderMillis ?? 0;
    const migrations = projectFolder();
    mkdirSync(path.join(migrations, 'meta'), { recursive: true });
    const entries = [1, last, last + 1].map((when, idx) => {
      const tag = `000${String(idx)}_probe`;
      writeFileSync(path.join(migrations, `${tag}.sql`), 'SELECT 1;');
      return { idx, version: '7', when, tag, breakpoints: true };
    });
    writeFileSync(
      path.join(migrations, 'meta', '_journal.json'),
      JSON.stringify({ version: '7', dialect: 'postgresql', entries }),
    );

    await expect(migrationCounts(database.db)).resolves.toStrictEqual({
      applied: JOURNAL.length,
      pending: 1,
      later: 0,
    });
  });
});
