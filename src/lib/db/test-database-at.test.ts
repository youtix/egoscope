import path from 'node:path';

import { sql } from 'drizzle-orm';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { describe, expect, it, onTestFinished } from 'vitest';

import { DATABASE_TEST_TIMEOUT_MS } from './test-database';
import { createTestDatabaseAt } from './test-database-at';

import type { Database } from './types';

// The migrations of the project, in the order they apply.
const JOURNAL = readMigrationFiles({ migrationsFolder: path.join(process.cwd(), 'drizzle') });
// The first three migrations, up to 0002_players_games_and_event_types; quota_holds comes
// with 0007_quota_holds.
const EARLIER = 3;

/** The migrations that `db` recorded, oldest first, by hash and instant. */
async function recordedMigrations(db: Database) {
  return db
    .select({
      hash: sql<string>`hash`,
      createdAt: sql<number>`created_at`.mapWith(Number),
    })
    .from(sql`drizzle.__drizzle_migrations`)
    .orderBy(sql`id`);
}

/** How many tables named `name` the public schema of `db` holds. */
async function tablesNamed(db: Database, name: string): Promise<number> {
  return db.$count(sql`pg_catalog.pg_tables`, sql`schemaname = 'public' and tablename = ${name}`);
}

describe('createTestDatabaseAt', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[TRV-55] [TRV-76] applies the first migrations of the journal through Drizzle, and migrate() the others, as the deploy step does', async () => {
    const database = await createTestDatabaseAt(EARLIER);
    onTestFinished(database.close);
    const before = {
      recorded: await recordedMigrations(database.db),
      installation: await tablesNamed(database.db, 'installation'),
      quotaHolds: await tablesNamed(database.db, 'quota_holds'),
    };
    await database.migrate();

    expect(before).toStrictEqual({
      recorded: JOURNAL.slice(0, EARLIER).map(({ hash, folderMillis }) => ({
        hash,
        createdAt: folderMillis,
      })),
      installation: 1,
      quotaHolds: 0,
    });
    await expect(recordedMigrations(database.db)).resolves.toStrictEqual(
      JOURNAL.map(({ hash, folderMillis }) => ({ hash, createdAt: folderMillis })),
    );
    await expect(tablesNamed(database.db, 'quota_holds')).resolves.toBe(1);
  });

  it('[TRV-55] [TRV-76] gives a first installation no table and no schema of the migrations, until migrate() builds them', async () => {
    const database = await createTestDatabaseAt(0);
    onTestFinished(database.close);
    const before = {
      schemas: await database.db.$count(sql`pg_catalog.pg_namespace`, sql`nspname = 'drizzle'`),
      tables: await database.db.$count(sql`pg_catalog.pg_tables`, sql`schemaname = 'public'`),
    };
    await database.migrate();

    expect(before).toStrictEqual({ schemas: 0, tables: 0 });
    await expect(recordedMigrations(database.db)).resolves.toHaveLength(JOURNAL.length);
    await expect(tablesNamed(database.db, 'installation')).resolves.toBe(1);
  });

  it('[TRV-76] refuses more migrations than the journal holds, before it starts a database', async () => {
    await expect(createTestDatabaseAt(JOURNAL.length + 1)).rejects.toThrow(
      `The journal holds ${String(JOURNAL.length)} migrations, fewer than the ${String(JOURNAL.length + 1)} asked for.`,
    );
  });
});
