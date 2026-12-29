import { sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase, createTestDatabaseAt, migrationCounts } from '@/lib/db';
import { parseServerEnv } from '@/lib/env';
import { err, ok } from '@/lib/result';
import { DATABASE_TEST_TIMEOUT_MS } from '@/lib/testing';

import { targetOf } from './restore-target';

import type { Database, DatabaseResult, MigrationResult } from '@/lib/db';
import type { ServerEnv } from '@/lib/env';

// The database behind `getDirectDb()`, and the migration of an empty one.
const harness = vi.hoisted(() => ({
  getDirectDb: vi.fn<() => Promise<DatabaseResult>>(),
  migrateDatabase: vi.fn<() => Promise<MigrationResult>>(),
}));

vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  ...harness,
}));

const NOT_CONFIGURED = { ok: false, error: { kind: 'database-not-configured' } } as const;
// A connection string, which nothing here connects to.
const TARGET_URL = 'postgresql://app@127.0.0.1:2/egoscope?sslmode=verify-full';
// An earlier version: the migrations before 0016_expected_game_start_time_tbd.
const EARLIER = 16;

/** The environment of a command that has both connection strings of its target. */
function environment(): ServerEnv {
  const parsed = parseServerEnv({
    ...process.env,
    DATABASE_URL: TARGET_URL,
    DATABASE_URL_UNPOOLED: TARGET_URL,
  });
  if (!parsed.ok) {
    throw new Error('The environment of the test is invalid.');
  }
  return parsed.env;
}

/** Gives the command a target that has applied the first `applied` migrations, and its migration. */
async function targetAt(applied: number): Promise<Database> {
  const created = await createTestDatabaseAt(applied);
  onTestFinished(created.close);
  harness.getDirectDb.mockResolvedValue({ ok: true, db: created.db });
  harness.migrateDatabase.mockImplementation(async () => {
    await created.migrate();
    return { ok: true };
  });
  return created.db;
}

/** Gives the command a target at the structure of this version. */
async function targetUpToDate(): Promise<Database> {
  const created = await createTestDatabase();
  onTestFinished(created.close);
  harness.getDirectDb.mockResolvedValue({ ok: true, db: created.db });
  return created.db;
}

/** Gives the command a target that a later version has migrated. */
async function targetAhead(): Promise<Database> {
  const target = await targetUpToDate();
  await target.execute(
    sql`insert into drizzle.__drizzle_migrations (hash, created_at)
      select 'later', max(created_at) + 1 from drizzle.__drizzle_migrations`,
  );
  return target;
}

/** Gives the command an empty target whose migration fails. */
async function targetThatFailsToMigrate(): Promise<Database> {
  const target = await targetAt(0);
  harness.migrateDatabase.mockResolvedValue(err({ kind: 'migration-failed', reason: '42501' }));
  return target;
}

describe('the target of the restore command', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('[TRV-53] [CL-TRV-19] takes a target at the structure of this version as it stands', async () => {
    const target = await targetUpToDate();

    await expect(targetOf(environment())).resolves.toStrictEqual(ok(target));
    expect(harness.migrateDatabase).not.toHaveBeenCalled();
  });

  it('[TRV-53] [CL-TRV-19] migrates a target that no migration has reached', async () => {
    const target = await targetAt(0);

    await expect(targetOf(environment())).resolves.toStrictEqual(ok(target));
    const counts = await migrationCounts(target);
    expect([counts.applied > 0, counts.pending]).toStrictEqual([true, 0]);
  });

  it.each([
    [
      'at the structure of an earlier version',
      async () => targetAt(EARLIER),
      '✖ restore: the target database holds the structure of an earlier version, which only a deployment changes, after a backup: deploy this version first, or run the command with the version deployed. Nothing was restored.',
    ],
    [
      'that a later version has migrated',
      targetAhead,
      '✖ restore: the target database holds the structure of a later version: restore into a new empty database, which no version has migrated yet, with PREVIOUS_DATABASE_URL_UNPOOLED set to the database that the installation leaves, or run the command with the version deployed. Nothing was restored.',
    ],
    [
      'empty, whose migration fails',
      targetThatFailsToMigrate,
      '✖ restore: the target database could not be migrated (42501): nothing was restored.',
    ],
  ])(
    '[TRV-53] [CL-TRV-19] refuses a target %s, and leaves it as it is',
    async (_what, prepare, line) => {
      const target = await prepare();
      const before = await migrationCounts(target);

      await expect(targetOf(environment())).resolves.toStrictEqual(err(line));
      await expect(migrationCounts(target)).resolves.toStrictEqual(before);
    },
  );

  it.each([
    ['its migration', () => harness.migrateDatabase.mockResolvedValue(NOT_CONFIGURED)],
    ['its connection', () => harness.getDirectDb.mockResolvedValue(NOT_CONFIGURED)],
  ])(
    '[TRV-53] throws as a bug when %s answers "not configured" beside both connection strings',
    async (_what, refuse) => {
      await targetAt(0);
      refuse();

      await expect(targetOf(environment())).rejects.toThrow(
        'The target database is not configured, though both its connection strings are set.',
      );
    },
  );
});
