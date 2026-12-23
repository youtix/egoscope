import 'server-only';

import { sql } from 'drizzle-orm';
import { readMigrationFiles } from 'drizzle-orm/migrator';

import { openConnection } from './database';
import { migrationConfig } from './migrations';

import type { DatabaseError } from './database';
import type { Transaction } from './transaction';
import type { Database } from './types';

export type MigrationError =
  | DatabaseError
  | Readonly<{
      kind: 'migration-failed';
      /**
       * The code of the failure, such as ECONNREFUSED or the SQLSTATE 28P01, and
       * never its message, which can name the host, the user or the database
       * (TRV-64); an error without a code, which names none, gives its message.
       */
      reason: string;
    }>;

export type MigrationResult =
  Readonly<{ ok: true }> | Readonly<{ ok: false; error: MigrationError }>;

/**
 * The reason of a failed query or connection, which a log may show (TRV-64): Drizzle wraps
 * the error of a failed query with the query, so the reason is the error it wraps. The
 * messages of Node, pg and Postgres can name the host and port, the user or the database of
 * the connection, all of it connection information that is never logged: an error with a
 * code, such as ECONNREFUSED or the SQLSTATE 28P01, gives the code alone.
 */
export function reasonOf(error: unknown): string {
  const failure = error instanceof Error && error.cause instanceof Error ? error.cause : error;
  return failure instanceof Error && 'code' in failure && typeof failure.code === 'string'
    ? failure.code
    : String(failure);
}

/**
 * The migration of the deploy step (TRV-76): applies every pending migration
 * through the direct connection, `DATABASE_URL_UNPOOLED`, in one transaction,
 * so that a failure leaves the structure as it was and fails the deployment. A
 * failure gives its code, never a message that names the connection (TRV-64).
 */
export async function migrateDatabase(): Promise<MigrationResult> {
  try {
    // PGlite migrates as it opens, so opening can fail like migrating.
    const direct = await openConnection('direct');
    if (!direct.ok) {
      return direct;
    }
    await direct.open.migrate();
    return { ok: true };
  } catch (error) {
    return { ok: false, error: { kind: 'migration-failed', reason: reasonOf(error) } };
  }
}

/**
 * How many migrations a database has recorded as applied, how many of the journal it has not,
 * and how many of those applied are later than the journal's last one, which only a later
 * version of the application has.
 */
export type MigrationCounts = Readonly<{ applied: number; pending: number; later: number }>;

// Where Drizzle's migrators record the migrations they applied, in a schema of their own.
const MIGRATIONS_SCHEMA = 'drizzle';
const MIGRATIONS_TABLE = '__drizzle_migrations';

/**
 * The migrations that `db`, a database or a transaction, has applied and those that the deploy
 * step would apply (TRV-55, TRV-76), by the rule of Drizzle's migrators: applied, the rows of
 * `drizzle.__drizzle_migrations`; pending, the migrations of the journal later than the
 * greatest `created_at` there, or all of them without a row or without the table. Later than
 * this version, the rows past the last migration of the journal: a later version migrated the
 * database, whose structure this one does not know (TRV-53). It looks for
 * the table in the catalog and never creates it, nor its schema, and never compares the
 * migrations' hashes nor counts the differences.
 */
export async function migrationCounts(db: Database | Transaction): Promise<MigrationCounts> {
  const journal = readMigrationFiles(migrationConfig());
  const [table] = await db
    .select({ found: sql<number>`1` })
    .from(sql`pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace`)
    .where(sql`n.nspname = ${MIGRATIONS_SCHEMA} and c.relname = ${MIGRATIONS_TABLE}`);
  if (table === undefined) {
    return { applied: 0, pending: journal.length, later: 0 };
  }
  // created_at is a bigint, which node-postgres gives as a string and PGlite as a number;
  // without a row, the greatest is -Infinity, below every migration.
  const rows = await db
    .select({ createdAt: sql<number>`created_at`.mapWith(Number) })
    .from(sql`${sql.identifier(MIGRATIONS_SCHEMA)}.${sql.identifier(MIGRATIONS_TABLE)}`);
  const last = Math.max(...rows.map((row) => row.createdAt));
  const pending = journal.filter((migration) => migration.folderMillis > last);
  const newest = Math.max(...journal.map((migration) => migration.folderMillis));
  const later = rows.filter((row) => row.createdAt > newest);
  return { applied: rows.length, pending: pending.length, later: later.length };
}
