import 'server-only';

import { migrationCounts, reasonOf } from '@/lib/db';
import { open } from '@/lib/incidents';
import { err, ok } from '@/lib/result';
import { now, toEpochMs } from '@/lib/time';

import { recordStored, storeBackup } from './attempt';
import { packSnapshot } from './backup';
import { catalogEntries, readCatalog } from './catalog-archive';
import { FORMER_TABLES } from './former-tables';
import { backupName, pruneBackups } from './prune';

import type { Attempt } from './attempt';
import type { CatalogArchive, CatalogRefusal } from './catalog-archive';
import type { BackupFailureCause, StorageCallAccess } from './storage-calls';
import type { BackupStorage, StoredFile } from '@/lib/backup-storage';
import type { Database, MigrationError, MigrationResult } from '@/lib/db';
import type { Result } from '@/lib/result';
import type { EpochMs } from '@/lib/time';

/** The step before a migration: the backup storage, and the migration that follows a stored backup. */
export type BeforeMigrationRequest = Readonly<{
  storage: BackupStorage;
  migrate: () => Promise<MigrationResult>;
}>;

/** What became of the incident "backup failed" of a failed backup: opened, already open, or not written. */
export type IncidentWrite =
  | Readonly<{ state: 'opened' | 'already_open' }>
  | Readonly<{ state: 'not_written'; reason: string }>;

/**
 * What became of a stored backup once the migration succeeded: its register row, the journal
 * entry and the rotation written, and whether the rotation left the register in doubt; or the
 * step that could not be written, with its code.
 */
export type Registration =
  | Readonly<{ written: true; inDoubt: boolean }>
  | Readonly<{ written: false; step: 'record' | 'rotation'; reason: string }>;

/**
 * Why the step left the structure as it was, or why the migration failed: the database could
 * not be read, with its code; a table or a column that the archive cannot hold; the backup
 * failed, with its cause and its incident; or the migration failed, with the backup it followed.
 */
export type BeforeMigrationFailure =
  | Readonly<{ kind: 'database_unreadable'; reason: string }>
  | CatalogRefusal
  | Readonly<{ kind: 'backup_failed'; cause: BackupFailureCause; incident: IncidentWrite }>
  | Readonly<{ kind: 'migration_failed'; error: MigrationError; backup: string | null }>;

/**
 * A structure brought up to date: without a backup, for a database that no migration changes
 * or a first installation, which holds no data; or after the backup `name`, with its registration.
 */
export type BeforeMigrationDone =
  | Readonly<{ backup: 'not_needed'; why: 'up_to_date' | 'first_installation' }>
  | Readonly<{ backup: 'stored'; name: string; registration: Registration }>;

/** What the step before a migration came to (TRV-55, CL-TRV-19). */
export type BeforeMigrationOutcome = Result<BeforeMigrationDone, BeforeMigrationFailure>;

// The bound of the step's storage calls: ten minutes, well inside the 45 minutes that a Vercel
// build may last (hosting sheet), so that a call that hangs fails the backup with a cause.
const STEP_TIMEOUT_MS = 600_000;

/** The value of `work`, or the code of the error it threw, which names no host nor secret (TRV-64). */
async function guarded<T>(work: () => Promise<T>): Promise<Result<T, string>> {
  try {
    return ok(await work());
  } catch (error) {
    return err(reasonOf(error));
  }
}

/** The archive of the catalog of `db`, read in a read-only transaction of its own, or why it cannot be. */
async function catalogOf(
  db: Database,
): Promise<Result<Result<CatalogArchive, CatalogRefusal>, string>> {
  return guarded(async () =>
    // Read only as a safety: readCatalog only selects, so no test can tell the option apart.
    db.transaction(async (tx) => readCatalog(tx, FORMER_TABLES), { accessMode: 'read only' }),
  );
}

/**
 * Opens the incident "backup failed" of `cause` in a transaction of its own, which the old
 * structure may refuse (CL-TRV-04): a refused write is reported, never thrown.
 */
async function openIncident(db: Database, cause: BackupFailureCause): Promise<IncidentWrite> {
  const opened = await guarded(async () =>
    db.transaction(async (tx) => open(tx, { kind: 'backup_failed', cause })),
  );
  if (!opened.ok) {
    return { state: 'not_written', reason: opened.error };
  }
  return { state: opened.value === null ? 'already_open' : 'opened' };
}

/**
 * The access of the step's storage calls to `storage`, which record nothing in the
 * application's tables, bounded from `startedAt` by the step's time limit.
 */
function accessOf(storage: BackupStorage, startedAt: EpochMs): StorageCallAccess {
  return {
    storage,
    context: {
      deadline: toEpochMs(startedAt + STEP_TIMEOUT_MS),
      signal: AbortSignal.timeout(STEP_TIMEOUT_MS),
    },
    recording: 'nothing',
  };
}

/**
 * Writes the stored backup of `attempt` into the register, journals it, then rotates in
 * `storage`, once the structure is up to date: a refused write is reported in the outcome,
 * never thrown. The rotation's calls are bounded from its own start, however long the
 * migration lasted.
 */
async function register(
  db: Database,
  storage: BackupStorage,
  { attempt, stored }: Readonly<{ attempt: Attempt; stored: StoredFile }>,
): Promise<Registration> {
  const recorded = await guarded(async () => recordStored(db, attempt, stored));
  if (!recorded.ok) {
    return { written: false, step: 'record', reason: recorded.error };
  }
  const { context } = accessOf(storage, now());
  const rotation = await guarded(async () => pruneBackups(db, { storage, context }));
  return rotation.ok
    ? { written: true, inDoubt: rotation.value.inDoubt }
    : { written: false, step: 'rotation', reason: rotation.error };
}

/** The migration of `request`, after the backup `name` or without one. */
async function migrated(
  request: BeforeMigrationRequest,
  name: string | null,
): Promise<Result<null, BeforeMigrationFailure>> {
  const result = await request.migrate();
  return result.ok
    ? ok(null)
    : err({ kind: 'migration_failed', error: result.error, backup: name });
}

/**
 * Stores the archive of the catalog `archive` of `db`, then migrates, then registers the
 * backup: the instant taken now is the backup's start, the archive's and the file's name's.
 */
async function backUpThenMigrate(
  db: Database,
  archive: CatalogArchive,
  request: BeforeMigrationRequest,
): Promise<BeforeMigrationOutcome> {
  const attempt: Attempt = { kind: 'before_update', startedAt: now() };
  const name = backupName(attempt.kind, attempt.startedAt);
  const access = accessOf(request.storage, attempt.startedAt);
  const read = async () =>
    packSnapshot(db, attempt.startedAt, (tx) => catalogEntries(tx, archive, attempt.startedAt));
  const stored = await guarded(async () => storeBackup(db, { ...access, name, archive: read }));
  if (!stored.ok) {
    return err({ kind: 'database_unreadable', reason: stored.error });
  }
  if (!stored.value.ok) {
    const cause = stored.value.error;
    return err({ kind: 'backup_failed', cause, incident: await openIncident(db, cause) });
  }
  const migration = await migrated(request, name);
  if (!migration.ok) {
    return migration;
  }
  const registration = await register(db, request.storage, {
    attempt,
    stored: stored.value.value,
  });
  return ok({ backup: 'stored', name, registration });
}

/**
 * The step of the deploy before every migration (TRV-55, CL-TRV-19, CA-TRV-25): when `db`, the
 * direct connection, has migrations pending and has recorded some, it backs the database up as
 * it stands, in the structure of the version that still serves, read from the catalog, as a
 * backup of the kind `before_update`, and migrates only once the file is stored and verified;
 * then it records the backup, journals it and rotates. Before the migration it writes nothing
 * into the application's tables, and its storage calls go out without the quota guard: the
 * backup storage's one limit, `quotas.backupStorage.requestsPerHour`, is a reference value that
 * the app does not enforce (`enforced: false`, REFERENCE_KEYS of the quotas). Without a pending
 * migration, or for a first installation, it migrates without a backup. A backup that fails
 * leaves the structure unchanged and opens "backup failed" with its cause when the structure
 * lets the write through; a database it cannot read, a table that nothing classifies and a
 * column that the archive cannot write fail it too, opening no incident. After a migration that
 * succeeded, a write that fails is reported and leaves the outcome a success. The outcome
 * names only closed causes, error codes, tables and columns, never a key, a token or a
 * connection (TRV-64).
 */
export async function beforeMigration(
  db: Database,
  request: BeforeMigrationRequest,
): Promise<BeforeMigrationOutcome> {
  const counts = await guarded(async () => migrationCounts(db));
  if (!counts.ok) {
    return err({ kind: 'database_unreadable', reason: counts.error });
  }
  const { applied, pending } = counts.value;
  if (pending === 0 || applied === 0) {
    const migration = await migrated(request, null);
    const why = pending === 0 ? 'up_to_date' : 'first_installation';
    return migration.ok ? ok({ backup: 'not_needed', why }) : migration;
  }
  const catalog = await catalogOf(db);
  if (!catalog.ok) {
    return err({ kind: 'database_unreadable', reason: catalog.error });
  }
  if (!catalog.value.ok) {
    return catalog.value;
  }
  return backUpThenMigrate(db, catalog.value.value, request);
}
