/**
 * The target of the restore command (TRV-53, CL-TRV-06, CL-TRV-19): the database that its
 * environment names, in the structure of this version, or the sentence that refuses it.
 */
import { getDirectDb, migrateDatabase, migrationCounts } from '@/lib/db';
import { err, ok } from '@/lib/result';

import { codeOf } from './restore-texts';

import type { Database, MigrationCounts } from '@/lib/db';
import type { ServerEnv } from '@/lib/env';
import type { Result } from '@/lib/result';

/** What the command says when it has no Postgres server to restore into. */
const NO_TARGET =
  '✖ restore: no target database: set DATABASE_URL and DATABASE_URL_UNPOOLED to the connection strings of the database to restore into. Nothing was restored.';
/** What the command says of a target that holds the structure of an earlier version. */
const TARGET_BEHIND =
  '✖ restore: the target database holds the structure of an earlier version, which only a deployment changes, after a backup: deploy this version first, or run the command with the version deployed. Nothing was restored.';
/** What the command says of a target that a later version of the application has migrated. */
const TARGET_AHEAD =
  '✖ restore: the target database holds the structure of a later version: restore into a new empty database, which no version has migrated yet, with PREVIOUS_DATABASE_URL_UNPOOLED set to the database that the installation leaves, or run the command with the version deployed. Nothing was restored.';

/** The bug of a connection "not configured", which both connection strings of a valid environment exclude. */
const notConfigured = () =>
  new Error('The target database is not configured, though both its connection strings are set.');

/** The migrations of `target`, applied, pending and later than this version's, or what the command says when it cannot read them. */
async function countsOf(target: Database): Promise<Result<MigrationCounts, string>> {
  try {
    return ok(await migrationCounts(target));
  } catch (error) {
    return err(
      `✖ restore: the target database could not be read (${codeOf(error)}): nothing was restored.`,
    );
  }
}

/** Migrates the empty target `target`, or gives what the command says when the migration fails. */
async function migrated(target: Database): Promise<Result<Database, string>> {
  const migration = await migrateDatabase();
  if (migration.ok) {
    return ok(target);
  }
  if (migration.error.kind === 'database-not-configured') {
    throw notConfigured();
  }
  return err(
    `✖ restore: the target database could not be migrated (${migration.error.reason}): nothing was restored.`,
  );
}

/**
 * The target of the command, the Postgres server of DATABASE_URL_UNPOOLED, in the structure of
 * this version, or what the command says instead. Without DATABASE_URL beside it, the
 * application would take a database in memory, which the command refuses. It migrates only a
 * database that no migration has reached, which holds nothing to back up, and refuses one that
 * lacks some of them: no structure changes without a backup first (CL-TRV-19). It refuses too
 * one that a later version has migrated: the restore would leave the tables and the columns
 * that this version does not know as they were or empty, and its check would not see them.
 */
export async function targetOf(env: ServerEnv): Promise<Result<Database, string>> {
  if (env.DATABASE_URL === undefined || env.DATABASE_URL_UNPOOLED === undefined) {
    return err(NO_TARGET);
  }
  const target = await getDirectDb();
  if (!target.ok) {
    throw notConfigured();
  }
  const counts = await countsOf(target.db);
  if (!counts.ok) {
    return counts;
  }
  const { applied, pending, later } = counts.value;
  if (applied === 0) {
    return migrated(target.db);
  }
  if (later > 0) {
    return err(TARGET_AHEAD);
  }
  return pending === 0 ? ok(target.db) : err(TARGET_BEHIND);
}
