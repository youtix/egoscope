/**
 * The restore command (TRV-53, CA-TRV-16, CL-TRV-05, CL-TRV-06, operations.md §2.5), which a
 * developer runs by hand (ADR 0014), never the application:
 *
 *   bun --no-env-file --tsconfig-override=tsconfig.commands.json scripts/restore.ts <file>
 *   bun --no-env-file --tsconfig-override=tsconfig.commands.json scripts/restore.ts --backup <name>
 *
 * (tsconfig.commands.json says why it resolves modules as the unit tests do.)
 *
 * It restores a full export, or a backup that is a local file or that it downloads from the
 * backup storage by name, into the database of DATABASE_URL_UNPOOLED: the current database,
 * whose application data it replaces, or a new empty one, which it migrates first. It never
 * changes the structure of a database that holds one, since no backup would precede the change
 * (CL-TRV-19): it refuses a target behind this version. The backup taken before an update holds
 * the structure of the version before it: restore it with that version, into a new empty
 * database when the update has changed the structure of the current one. The command never
 * overwrites the withdrawal ledger nor the account data. Stop the application and its
 * scheduled tasks first: whatever they write meanwhile is replaced or lost. Its environment:
 *
 * - DATABASE_URL and DATABASE_URL_UNPOOLED: the pooled and the direct connection strings of
 *   the target, as the deployment configuration holds them. Without both, the application
 *   would take a database in memory, so the command refuses and restores nothing.
 * - BACKUP_ENCRYPTION_KEY: the key the backup was made with, read from the environment and
 *   never asked for nor printed; a backup made under an earlier key is restored by running
 *   the command with that key. A full export needs no key.
 * - INITIAL_PASSWORD: needed only for a target without an account, which the restore creates
 *   from it; the owner then logs in with it and chooses a new password.
 * - PREVIOUS_DATABASE_URL_UNPOOLED: for a restore into a new database, the direct
 *   connection string of the database that the installation leaves, while it is still
 *   reachable: the restore first copies its withdrawal ledger and continues every number
 *   from it. Its fingerprints match the restored events only while FINGERPRINT_KEY is the
 *   same in both installations. Without it, events withdrawn after the file's date may come
 *   back, and the summary says so; the summary of a later restore into the same database
 *   no longer says it, since that database then holds its account, so read the first one.
 * - the backup storage's variables, for `--backup`.
 *
 * It prints the restore summary and ends by naming the next step, the installation check,
 * which rewrites the wake plan. A refused file restores nothing and exits with 1. A restore
 * whose consistency check fails is kept: the command prints each failed check and exits
 * with 1 (CL-TRV-06).
 */
import { readFile } from 'node:fs/promises';

import { backupStorage } from '@/lib/backup-storage';
import { archiveOf, downloadBackup, restore, restoreSummary } from '@/lib/backups';
import { getDirectDb, getPreviousDirectDb, migrateDatabase, migrationCounts } from '@/lib/db';
import { readServerEnv } from '@/lib/env';
import { copyLedger } from '@/lib/events';
import { err, ok } from '@/lib/result';
import { now, toEpochMs } from '@/lib/time';

import { checkText, refusalText, summaryLines } from './restore-texts';

import type { LedgerReapplied, Restored, RestoreSteps } from '@/lib/backups';
import type { Database, MigrationCounts } from '@/lib/db';
import type { Secret, ServerEnv } from '@/lib/env';
import type { Result } from '@/lib/result';

const USAGE =
  'Usage: bun --no-env-file --tsconfig-override=tsconfig.commands.json scripts/restore.ts <file> | --backup <name>';
// How long the download of a backup may take.
const DOWNLOAD_MS = 600_000;

/** What re-applies nothing: the result of the re-application step until it is filled. */
const NOTHING_REAPPLIED: LedgerReapplied = {
  playersDeletedAgain: 0,
  eventsWithdrawnAgain: 0,
  eventsToCheck: [],
};

/**
 * Step 4 of operations.md §2.5, in the restore's transaction: re-apply the withdrawal ledger.
 * The task SX-ledger-reapply fills it with `withdrawal.reapplyLedger(tx, backup)`, which
 * deletes again each restored player that a deleted-player entry matches, withdraws again
 * each restored event that a live fingerprint certainly matches, lists the ambiguous ones,
 * keeps the larger of the counter and the backup's `withdrawnEventCount`, and records the
 * full recalculation, whatever it re-applied (CL-TRV-06, CL-SEN-18). It erases several
 * events in one transaction, so it locks every one of their event rows, in ascending id,
 * before its first case lock, as the comment of `eraseEventData` in
 * `src/lib/sensitivity/erase.ts` requires: erasing them one by one would hold a case row
 * while waiting for an event row that a one-event erasure in the same case holds, a
 * deadlock. Until then it re-applies nothing, and the consistency check reports a counter
 * below the backup's.
 */
const reapplyLedger: RestoreSteps['reapplyLedger'] = () => NOTHING_REAPPLIED;

/** What the command says when it has no Postgres server to restore into. */
const NO_TARGET =
  '✖ restore: no target database: set DATABASE_URL and DATABASE_URL_UNPOOLED to the connection strings of the database to restore into. Nothing was restored.';
/** What the command says of a target that holds the structure of an earlier version. */
const TARGET_BEHIND =
  '✖ restore: the target database holds the structure of an earlier version, which only a deployment changes, after a backup: deploy this version first, or run the command with the version deployed. Nothing was restored.';

/** Where the file comes from: a local path, or the name of a backup in the backup storage. */
export type Source =
  Readonly<{ kind: 'file'; path: string }> | Readonly<{ kind: 'backup'; name: string }>;

/** The source that the command's arguments name, or null when they name none. */
export function sourceOf(args: readonly string[]): Source | null {
  const [first, second, ...rest] = args;
  if (first === undefined || rest.length > 0) {
    return null;
  }
  if (first === '--backup') {
    return second === undefined ? null : { kind: 'backup', name: second };
  }
  return second === undefined && !first.startsWith('--') ? { kind: 'file', path: first } : null;
}

/** The bytes of the file that `source` names, read from the disk or downloaded. */
async function bytesOf(db: Database, source: Source): Promise<Result<Uint8Array, string>> {
  if (source.kind === 'backup') {
    const context = {
      deadline: toEpochMs(now() + DOWNLOAD_MS),
      signal: AbortSignal.timeout(DOWNLOAD_MS),
    };
    const downloaded = await downloadBackup(db, { storage: backupStorage(), context }, source.name);
    return downloaded.ok ? downloaded : err(refusalText(downloaded.error));
  }
  try {
    return ok(await readFile(source.path));
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? String(error.code) : 'unreadable';
    return err(
      `The file ${source.path} cannot be read (${code}): give the path of an export or a backup.`,
    );
  }
}

/** The archive that `source` holds, decrypted under `key` when it is a backup, or what the command says of it. */
async function archiveFrom(
  db: Database,
  source: Source,
  key: Secret | null,
): Promise<Result<Uint8Array, string>> {
  const file = await bytesOf(db, source);
  if (!file.ok) {
    return file;
  }
  const archive = archiveOf(file.value, key);
  return archive.ok ? archive : err(refusalText(archive.error));
}

/** The database that the installation leaves, or null without its URL. */
async function previousDatabase(): Promise<Database | null> {
  const previous = await getPreviousDirectDb();
  return previous.ok ? previous.db : null;
}

/** The steps that the command gives the restore, with the database that the installation leaves, when given. */
export function stepsOf(previous: Database | null): RestoreSteps {
  return { previous, copyLedger, reapplyLedger };
}

/** Prints what the restore did, its summary first; its exit status. */
async function reported(db: Database, restored: Restored): Promise<number> {
  const summary = await restoreSummary(db);
  if (summary === null) {
    // The restore commits its report with the data, so a committed restore always has one.
    throw new Error('A restore was committed without its report.');
  }
  for (const line of summaryLines(summary)) {
    console.info(line);
  }
  if (restored.accountCreated) {
    console.info(
      'The target had no account: log in with INITIAL_PASSWORD, then choose a new password.',
    );
  }
  for (const failed of restored.failedChecks) {
    console.error(`✖ ${checkText(failed)}`);
  }
  console.info(
    'Next step: run the installation check of the status screen, which rewrites the wake plan.',
  );
  return restored.failedChecks.length === 0 ? 0 : 1;
}

/** The code of a connection lost or refused, never its message, which can name the host (TRV-64). */
function codeOf(error: unknown): string {
  const failure = error instanceof Error && error.cause instanceof Error ? error.cause : error;
  return failure instanceof Error && 'code' in failure ? String(failure.code) : 'unexpected';
}

/** What the command restores: its source, the backup key, and the steps it gives the restore. */
export type Restoring = Readonly<{ source: Source; key: Secret | null; steps: RestoreSteps }>;

/**
 * The restore of `source` into `target`, with `steps`, or what the command says instead: a
 * refusal, or a stop that the transaction undid whole.
 */
async function restoredFrom(
  target: Database,
  { source, key, steps }: Restoring,
): Promise<Result<Restored, string>> {
  try {
    const archive = await archiveFrom(target, source, key);
    if (!archive.ok) {
      return err(`✖ restore: ${archive.error}`);
    }
    const restored = await restore(target, archive.value, steps);
    return restored.ok
      ? restored
      : err(`✖ restore: ${refusalText(restored.error)} Nothing was restored.`);
  } catch (error) {
    return err(
      `✖ restore: the restore stopped (${codeOf(error)}); its transaction keeps all of it or none of it: run the command again.`,
    );
  }
}

/**
 * The restore of `source` into `target`, in the structure of this version, with `steps`, and
 * the summary it prints (TRV-53, CL-TRV-06): its exit status, 1 for a refusal, a stop, or a
 * restore kept whose consistency check failed. A stop after the commit says that the restore
 * is kept, since a second run would restore again.
 */
export async function restoreFrom(target: Database, restoring: Restoring): Promise<number> {
  const restored = await restoredFrom(target, restoring);
  if (!restored.ok) {
    console.error(restored.error);
    return 1;
  }
  try {
    return await reported(target, restored.value);
  } catch (error) {
    console.error(
      `✖ restore: the restore is kept, but its summary could not be read (${codeOf(error)}): do not run the command again; run the installation check of the status screen.`,
    );
    return 1;
  }
}

/** The bug of a connection "not configured", which both connection strings of a valid environment exclude. */
const notConfigured = () =>
  new Error('The target database is not configured, though both its connection strings are set.');

/** The migrations that `target` has applied and those it has not, or what the command says when it cannot read them. */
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
 * lacks some of them: no structure changes without a backup first (CL-TRV-19).
 */
async function targetOf(env: ServerEnv): Promise<Result<Database, string>> {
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
  const { applied, pending } = counts.value;
  if (applied === 0) {
    return migrated(target.db);
  }
  return pending === 0 ? ok(target.db) : err(TARGET_BEHIND);
}

/** What the command restores and into which database, in the structure of this version. */
type Prepared = Readonly<{ source: Source; key: Secret | null; target: Database }>;

/** The source, the backup key and the target of the command, or what the command says instead. */
async function prepared(args: readonly string[]): Promise<Result<Prepared, string>> {
  const source = sourceOf(args);
  if (source === null) {
    return err(USAGE);
  }
  const env = readServerEnv();
  if (!env.ok) {
    return err(`✖ restore: the server environment is invalid: ${env.error.variables.join(', ')}.`);
  }
  const target = await targetOf(env.env);
  return target.ok
    ? ok({ source, key: env.env.BACKUP_ENCRYPTION_KEY ?? null, target: target.value })
    : target;
}

/**
 * The command, from its arguments to its exit status: the target and the previous database
 * come from its environment (CL-TRV-06, TRV-77 step 4).
 */
export async function main(args: readonly string[]): Promise<number> {
  const command = await prepared(args);
  if (!command.ok) {
    console.error(command.error);
    return 1;
  }
  const { source, key, target } = command.value;
  return restoreFrom(target, { source, key, steps: stepsOf(await previousDatabase()) });
}

if (import.meta.main) {
  process.exitCode = await main(process.argv.slice(2));
}
