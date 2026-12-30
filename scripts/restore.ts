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
 * (CL-TRV-19): it refuses a target behind this version, and one that a later version has
 * migrated. The backup taken before an update holds the structure of the version before it:
 * restore it with that version, into a new empty database when the update has changed the
 * structure of the current one. A version migrates an empty target before it opens the file, so
 * a database where a later version refused the file is no longer empty: create another. The
 * command never overwrites the withdrawal ledger nor the account data. Stop the application and
 * its scheduled tasks first: whatever they write meanwhile is replaced or lost. Its environment:
 *
 * - DATABASE_URL and DATABASE_URL_UNPOOLED: the pooled and the direct connection strings of
 *   the target, as the deployment configuration holds them. Without both, the application
 *   would take a database in memory, so the command refuses and restores nothing.
 * - FINGERPRINT_KEY: the value that the installation uses, by which the restore finds the
 *   players and the events of the file that the withdrawal ledger says to erase again. Without
 *   it, the command refuses and restores nothing; under another value it finds none of them.
 * - BACKUP_ENCRYPTION_KEY: the key the backup was made with, read from the environment and
 *   never asked for nor printed; a backup made under an earlier key is restored by running
 *   the command with that key. A full export needs no key.
 * - INITIAL_PASSWORD: needed only for a target without an account, which the restore creates
 *   from it; the owner then logs in with it and chooses a new password.
 * - PREVIOUS_DATABASE_URL_UNPOOLED: for a restore into a new database, the direct
 *   connection string of the database that the installation leaves, while it is still
 *   reachable: the restore first copies its withdrawal ledger and continues every number
 *   from it. It may hold the structure of a later version: the identifiers of a table that
 *   an update dropped or renamed there continue from the file's values alone. Its
 *   fingerprints match the restored events only while FINGERPRINT_KEY is the same in both
 *   installations. Without it, events withdrawn after the file's date may come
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
import { getPreviousDirectDb } from '@/lib/db';
import { readServerEnv } from '@/lib/env';
import { copyLedger } from '@/lib/events';
import { err, ok } from '@/lib/result';
import { now, toEpochMs } from '@/lib/time';
import { reapplyLedger } from '@/lib/withdrawal';

import { targetOf } from './restore-target';
import { checkText, codeOf, refusalText, stopText, summaryLines } from './restore-texts';

import type { Restored, RestoreSteps } from '@/lib/backups';
import type { Database } from '@/lib/db';
import type { Secret } from '@/lib/env';
import type { Result } from '@/lib/result';

const USAGE =
  'Usage: bun --no-env-file --tsconfig-override=tsconfig.commands.json scripts/restore.ts <file> | --backup <name>';
// How long the download of a backup may take.
const DOWNLOAD_MS = 600_000;
/** What the command says without the key of the withdrawal ledger. */
const NO_LEDGER_KEY =
  '✖ restore: FINGERPRINT_KEY is not set: set it to the value that the installation uses, by which the restore finds what the withdrawal ledger says to erase again. Nothing was restored.';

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
    return err(stopText(error, steps.previous !== null));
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

/** What the command restores and into which database, in the structure of this version. */
type Prepared = Readonly<{ source: Source; key: Secret | null; target: Database }>;

/**
 * The source, the backup key and the target of the command, or what the command says instead.
 * It refuses a missing FINGERPRINT_KEY before it opens the target, which it would migrate when
 * empty: every restore of a player reads the ledger under that key (CL-TRV-06).
 */
async function prepared(args: readonly string[]): Promise<Result<Prepared, string>> {
  const source = sourceOf(args);
  if (source === null) {
    return err(USAGE);
  }
  const env = readServerEnv();
  if (!env.ok) {
    return err(`✖ restore: the server environment is invalid: ${env.error.variables.join(', ')}.`);
  }
  if (env.env.FINGERPRINT_KEY === undefined) {
    return err(NO_LEDGER_KEY);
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
