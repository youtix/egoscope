import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { sql } from 'drizzle-orm';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { createFakeBackupStorage } from '@/lib/backup-storage';
import { createTestDatabaseAt, migrationCounts } from '@/lib/db';
import { DATABASE_TEST_TIMEOUT_MS } from '@/lib/testing';

import type { BackupStorage } from '@/lib/backup-storage';
import type { Database, DatabaseResult, MigrationResult } from '@/lib/db';

// The backup storage, the direct connection and the migration of the step run in this process.
const harness = vi.hoisted(() => ({
  backupStorage: vi.fn<() => BackupStorage>(),
  getDirectDb: vi.fn<() => Promise<DatabaseResult>>(),
  migrateDatabase: vi.fn<() => Promise<MigrationResult>>(),
}));

vi.mock(import('@/lib/backup-storage'), async (importOriginal) => ({
  ...(await importOriginal()),
  backupStorage: harness.backupStorage,
}));

vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDirectDb: harness.getDirectDb,
  migrateDatabase: harness.migrateDatabase,
}));

const ROOT = path.join(import.meta.dirname, '..');
// Ports where nothing listens, so that a connection is refused at once.
const POOLED_URL = 'postgresql://app@127.0.0.1:1/egoscope?sslmode=verify-full';
const DIRECT_URL = 'postgresql://app@127.0.0.1:2/egoscope?sslmode=verify-full';

// A backup key and token, made up, which the build log never shows (TRV-64).
const BACKUP_KEY = Buffer.alloc(32, 7).toString('base64');
const BACKUP_TOKEN = 'made-up-backup-token';

// A production deployment, with every value that it requires but those of its
// database (accounts-and-keys sheet), all made up.
const PRODUCTION = {
  VERCEL_ENV: 'production',
  APP_BASE_URL: 'https://egoscope.example.invalid',
  CRON_SECRET: 'k'.repeat(43),
  INITIAL_PASSWORD: 'p'.repeat(12),
  FINGERPRINT_KEY: 'k'.repeat(43),
};

// An earlier version: the migrations before 0016_expected_game_start_time_tbd.
const EARLIER = 16;
const MAX_FILE_BYTES = 50_000_000;

type Outcome = Readonly<{ status: number | null; output: string }>;

/**
 * Runs the deploy step as the production build does, with these deployment
 * variables only: it inherits the environment of the test, where every variable
 * of the server environment starts unset (vitest.config.ts).
 */
function migrate(variables: Readonly<Record<string, string>>): Outcome {
  const result = spawnSync('bun', ['run', 'db:migrate'], {
    cwd: ROOT,
    encoding: 'utf8',
    env: { ...process.env, ...variables },
  });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

describe('the deploy step', { timeout: 60_000 }, () => {
  it.each([
    ['a preview', { VERCEL_ENV: 'preview' }],
    ['a local run', {}],
  ])('[TRV-76] leaves the database untouched on %s', (_where, variables) => {
    const { status, output } = migrate(variables);

    expect(status).toBe(0);
    expect(output).toContain('not a production deployment, so the database is left untouched');
  });

  it('[TRV-76] fails the build when the production database is not configured', () => {
    const { status, output } = migrate({ ...PRODUCTION, DATABASE_URL: POOLED_URL });

    expect(status).toBe(1);
    expect(output).toContain('the server environment is invalid: DATABASE_URL_UNPOOLED.');
  });

  it('[TRV-76] [TRV-55] [TRV-64] fails the build when the database cannot be read before the migrations, and never names the host, the key or the token', () => {
    const { status, output } = migrate({
      ...PRODUCTION,
      DATABASE_URL: POOLED_URL,
      DATABASE_URL_UNPOOLED: DIRECT_URL,
      BACKUP_ENCRYPTION_KEY: BACKUP_KEY,
      BACKUP_GITHUB_REPOSITORY: 'example-owner/example-backups',
      BACKUP_GITHUB_TOKEN: BACKUP_TOKEN,
    });

    expect(status).toBe(1);
    expect(output).toContain(
      '✖ db:migrate: the database could not be read for the backup before the migrations: ECONNREFUSED. The structure is unchanged, and the previous version keeps serving.',
    );
    for (const secret of ['127.0.0.1', BACKUP_KEY, BACKUP_TOKEN]) {
      expect(output).not.toContain(secret);
    }
  });

  it('[TRV-14] [TRV-64] refuses a connection string without sslmode=verify-full, and never prints it', () => {
    const { status, output } = migrate({
      ...PRODUCTION,
      DATABASE_URL: 'postgresql://app:hunter2-value@127.0.0.1:1/egoscope',
      DATABASE_URL_UNPOOLED: DIRECT_URL,
    });

    expect(status).toBe(1);
    expect(output).toContain('the server environment is invalid: DATABASE_URL.');
    expect(output).not.toContain('hunter2-value');
  });

  it('[TRV-76] runs before next build in the production build', () => {
    const manifest: unknown = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

    expect(manifest).toMatchObject({
      scripts: { 'vercel-build': 'bun run db:migrate && bun scripts/next-build.ts' },
    });
  });
});

/** Every column of the application's tables in `db`, and the migrations it has recorded. */
async function structureOf(db: Database) {
  const columns = await db
    .select({
      table: sql<string>`table_name`,
      column: sql<string>`column_name`,
      type: sql<string>`data_type`,
      nullable: sql<string>`is_nullable`,
    })
    .from(sql`information_schema.columns`)
    .where(sql`table_schema = 'public'`)
    .orderBy(sql`table_name`, sql`ordinal_position`);
  return { columns, migrations: await migrationCounts(db) };
}

/** Runs the deploy step afresh in this process, and gives the exit code it leaves, which is put back. */
async function exitCodeOfStep(): Promise<typeof process.exitCode> {
  const before = process.exitCode;
  vi.resetModules();
  try {
    await import('./migrate');
    return process.exitCode;
  } finally {
    process.exitCode = before;
  }
}

describe('the deploy step with a migration pending', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[CA-TRV-25] [TRV-55] [CL-TRV-19] exits with 1 and leaves the structure unchanged when the backup before the update fails', async () => {
    const database = await createTestDatabaseAt(EARLIER);
    onTestFinished(database.close);
    const storage = createFakeBackupStorage({ maxFileBytes: MAX_FILE_BYTES });
    storage.failNext('upload', { kind: 'unavailable' });
    harness.backupStorage.mockReturnValue(storage);
    harness.getDirectDb.mockResolvedValue({ ok: true, db: database.db });
    // The real migrations, so that a step that ignored the failure would change the structure.
    harness.migrateDatabase.mockImplementation(async () => {
      await database.migrate();
      return { ok: true };
    });
    const production = {
      ...PRODUCTION,
      DATABASE_URL: POOLED_URL,
      DATABASE_URL_UNPOOLED: DIRECT_URL,
      BACKUP_ENCRYPTION_KEY: BACKUP_KEY,
    };
    for (const [name, value] of Object.entries(production)) {
      vi.stubEnv(name, value);
    }
    const errors = vi.spyOn(console, 'error').mockReturnValue();
    const before = await structureOf(database.db);

    const exitCode = await exitCodeOfStep();

    expect(exitCode).toBe(1);
    expect(errors.mock.calls).toStrictEqual([
      [
        '✖ db:migrate: the backup before the migrations failed, so nothing was migrated: the backup could not be uploaded: deploy again. The structure is unchanged, and the previous version keeps serving. The incident "backup failed" is open.',
      ],
    ]);
    expect(before.migrations.pending).toBeGreaterThan(0);
    await expect(structureOf(database.db)).resolves.toStrictEqual(before);
  });
});
