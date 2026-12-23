import 'server-only';

import { backups } from '@/lib/db';
import { close, open } from '@/lib/incidents';
import { record } from '@/lib/journal';
import { err, ok } from '@/lib/result';
import { now } from '@/lib/time';

import { backupKey, encrypt } from './encryption';
import { callStorage, causeOf, privateSpace, removeNamed } from './storage-calls';

import type { BackupKind } from './archive';
import type { StoredBackup } from './prune';
import type { BackupFailureCause, StorageCallAccess } from './storage-calls';
import type { StoredFile } from '@/lib/backup-storage';
import type { Database } from '@/lib/db';
import type { Result } from '@/lib/result';
import type { EpochMs } from '@/lib/time';

// The steps of one backup attempt, separable so that the before-update backup composes
// them around a migration with an archive read another way: store, then record.

/**
 * The file of one attempt, to store under its name: the archive it holds, read only once the
 * storage is ready, and what its storage calls record, which every one of them follows.
 */
export type BackupFile = StorageCallAccess &
  Readonly<{ name: string; archive: () => Promise<Uint8Array> }>;

/**
 * Checks that the listing holds the file of `attempt` complete at its full `size`, the
 * only proof that a backup is stored (TRV-50): `verification_failed` otherwise, the file
 * of its name being deleted first; the listing's own failure gives its cause.
 */
async function verified(
  db: Database,
  attempt: Readonly<{ name: string; size: number }> & StorageCallAccess,
): Promise<Result<StoredFile, BackupFailureCause>> {
  const listed = await callStorage(db, attempt, async () => attempt.storage.list(attempt.context));
  if (!listed.ok) {
    return err(causeOf(listed.error, 'storage_unreachable'));
  }
  const found = listed.value.find((file) => file.name === attempt.name);
  if (found?.complete === true && found.sizeBytes === attempt.size) {
    return ok(found);
  }
  await removeNamed(db, attempt.name, attempt);
  return err('verification_failed');
}

/**
 * Stores the archive of `file` encrypted with AES-256-GCM under the backup key, as one
 * file named `file.name` (TRV-50, CL-TRV-04): a missing key fails it before any storage
 * call; then the container, which it creates the first time, and its privacy are
 * checked before the archive is read; the upload goes through the quota guard, a file
 * above the size limit deferred (CL-TRV-28); and the listing verifies it. A failure
 * gives its cause, and a failed upload leaves no half-created file behind.
 */
export async function storeBackup(
  db: Database,
  file: BackupFile,
): Promise<Result<StoredFile, BackupFailureCause>> {
  const key = backupKey();
  if (key === null) {
    return err('missing_key');
  }
  const unfit = await privateSpace(db, file);
  if (unfit !== null) {
    return err(unfit.cause);
  }
  const bytes = encrypt(await file.archive(), key);
  const upload = await callStorage(db, { ...file, bytes: bytes.byteLength }, async () =>
    file.storage.upload(file.name, bytes, file.context),
  );
  if (!upload.ok) {
    await removeNamed(db, file.name, file);
    return err(causeOf(upload.error, 'upload_failed'));
  }
  if (upload.value.kind !== 'stored') {
    return err(upload.value.kind === 'not_private' ? 'storage_not_private' : 'upload_failed');
  }
  return verified(db, { ...file, size: bytes.byteLength });
}

/** One attempt as the register records it: its kind, its instant, and the run and pass it belongs to. */
export type Attempt = Readonly<{
  kind: BackupKind;
  startedAt: EpochMs;
  taskRunId?: number;
  passId?: string;
}>;

// The causes of a failed storing, which a backup stored and verified closes (CL-TRV-04);
// `verification_failed` closes with a rotation that leaves no doubt (prune.ts), so that
// no run closes and reopens it.
const STORING_CAUSES = [
  'missing_key',
  'missing_token',
  'storage_unreachable',
  'storage_not_private',
  'upload_failed',
] as const satisfies readonly BackupFailureCause[];

/** The columns of the register row of an attempt that ends now. */
function ended(attempt: Attempt) {
  return {
    kind: attempt.kind,
    startedAt: new Date(attempt.startedAt),
    finishedAt: new Date(now()),
  };
}

/**
 * Writes a failed attempt into the register with its cause, and opens "backup failed"
 * for that cause, which journals the failure, in one transaction (TRV-50, CL-TRV-04).
 */
export async function recordFailure(
  db: Database,
  attempt: Attempt,
  cause: BackupFailureCause,
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.insert(backups).values({ ...ended(attempt), status: 'failed', failureCause: cause });
    await open(tx, { kind: 'backup_failed', cause }, attempt.passId);
  });
}

/**
 * Writes a stored backup into the register with its file's name and size, closes the
 * incidents of the five causes of a failed storing and journals it, in one transaction
 * (TRV-50, CL-TRV-04). Returns the stored backup.
 */
export async function recordStored(
  db: Database,
  attempt: Attempt,
  file: StoredFile,
): Promise<StoredBackup> {
  const { name: objectName, sizeBytes } = file;
  return db.transaction(async (tx) => {
    const [row] = await tx
      .insert(backups)
      .values({ ...ended(attempt), status: 'done', objectName, sizeBytes })
      .returning({ id: backups.id });
    if (row === undefined) {
      throw new Error('The stored backup returned no row from its insert.');
    }
    for (const cause of STORING_CAUSES) {
      await close(tx, { kind: 'backup_failed', cause }, attempt.passId);
    }
    const run = attempt.taskRunId === undefined ? {} : { taskRunId: attempt.taskRunId };
    await record(tx, { messageKey: 'backup_stored', ...run });
    return { id: row.id, kind: attempt.kind, startedAt: attempt.startedAt, objectName, sizeBytes };
  });
}
