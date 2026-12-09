import 'server-only';

import { backups } from '@/lib/db';
import { close, open } from '@/lib/incidents';
import { record } from '@/lib/journal';
import { err, ok } from '@/lib/result';
import { now } from '@/lib/time';

import { archiveEntries } from './archive';
import { backupKey, encrypt } from './encryption';
import { backupName, pruneBackups } from './prune';
import { callStorage, causeOf, removeNamed } from './storage-calls';
import { zip } from './zip';

import type { BackupKind } from './archive';
import type { StoredBackup } from './prune';
import type { BackupFailureCause, StorageAccess } from './storage-calls';
import type { StoredFile } from '@/lib/backup-storage';
import type { Database } from '@/lib/db';
import type { Secret } from '@/lib/env';
import type { Result } from '@/lib/result';
import type { EpochMs } from '@/lib/time';

/** A backup to make now: its kind, the storage, and the run and pass it belongs to, when it has them. */
export type BackupRequest = StorageAccess &
  Readonly<{ kind: 'weekly' | 'manual'; taskRunId?: number; passId?: string }>;

/** A backup made: the stored backup, and whether its rotation left the register in doubt (CL-DSN-07). */
export type BackupMade = StoredBackup & Readonly<{ inDoubt: boolean }>;

/** What a backup attempt came to: the backup stored, or the cause of its failure (CL-TRV-04). */
export type BackupOutcome =
  | Readonly<{ ok: true; backup: BackupMade }>
  | Readonly<{ ok: false; error: Readonly<{ cause: BackupFailureCause }> }>;

/** The encrypted file of one attempt, to store under its name. */
type BackupFile = StorageAccess & Readonly<{ name: string; archive: Uint8Array; key: Secret }>;

/** One attempt as the register records it: its kind, its instant, and the run and pass it belongs to. */
type Attempt = Readonly<{
  kind: BackupKind;
  startedAt: EpochMs;
  taskRunId?: number;
  passId?: string;
}>;

// One snapshot, so that every file of the archive describes the same instant (TRV-51).
const SNAPSHOT = { isolationLevel: 'repeatable read', accessMode: 'read only' } as const;
// The causes of a failed storing, which a backup stored and verified closes (CL-TRV-04);
// `verification_failed` closes with a rotation that leaves no doubt (prune.ts).
const STORING_CAUSES = [
  'missing_key',
  'missing_token',
  'storage_unreachable',
  'storage_not_private',
  'upload_failed',
] as const satisfies readonly BackupFailureCause[];

/** The columns of the register row of an attempt that has just ended. */
function ended(attempt: Attempt) {
  return {
    kind: attempt.kind,
    startedAt: new Date(attempt.startedAt),
    finishedAt: new Date(now()),
  };
}

/** The bytes of `parts`, end to end. */
async function collect(parts: AsyncIterable<Uint8Array>): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const part of parts) {
    chunks.push(part);
    size += part.byteLength;
  }
  return Buffer.concat(chunks, size);
}

/**
 * The archive of every table that a backup holds (TRV-51, CL-TRV-05), read from `db`,
 * the direct connection, in one read-only, repeatable-read snapshot that closes before
 * any storage call, and packed with its kind in the manifest (operations.md §5.2).
 */
export async function packArchive(
  db: Database,
  kind: BackupKind,
  startedAt: EpochMs,
): Promise<Uint8Array> {
  return db.transaction(
    async (tx) => collect(zip(archiveEntries(tx, startedAt, kind), startedAt)),
    SNAPSHOT,
  );
}

/**
 * Checks that the listing holds the file of `attempt` complete at its full `size`, the
 * only proof that a backup is stored (TRV-50): `verification_failed` otherwise, the file
 * of its name being deleted first; the listing's own failure gives its cause.
 */
async function verified(
  db: Database,
  attempt: Readonly<{ name: string; size: number }> & StorageAccess,
): Promise<Result<StoredFile, BackupFailureCause>> {
  const listed = await callStorage(db, async () => attempt.storage.list(attempt.context));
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
 * Stores `file.archive` encrypted with AES-256-GCM under `file.key`, as one file named
 * `file.name` (TRV-50, CL-TRV-04): in the container, which it creates the first time;
 * only into a private space, which the upload checks first; through the quota guard,
 * a file above the size limit deferred (CL-TRV-28); then verified by the listing. A
 * failure gives its cause, and a failed upload leaves no half-created file behind.
 */
export async function storeBackup(
  db: Database,
  file: BackupFile,
): Promise<Result<StoredFile, BackupFailureCause>> {
  const container = await callStorage(db, async () => file.storage.ensureContainer(file.context));
  if (!container.ok) {
    return err(causeOf(container.error, 'storage_unreachable'));
  }
  const bytes = encrypt(file.archive, file.key);
  const upload = await callStorage(
    db,
    async () => file.storage.upload(file.name, bytes, file.context),
    bytes.byteLength,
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

/** The file of the attempt stored, or its cause: a missing backup key fails it before any read or storage call (CL-TRV-04). */
async function storedFile(
  db: Database,
  request: BackupRequest,
  startedAt: EpochMs,
): Promise<Result<StoredFile, BackupFailureCause>> {
  const key = backupKey();
  if (key === null) {
    return err('missing_key');
  }
  return storeBackup(db, {
    storage: request.storage,
    context: request.context,
    name: backupName(request.kind, startedAt),
    archive: await packArchive(db, request.kind, startedAt),
    key,
  });
}

/**
 * Makes a full backup of `request.kind`, `weekly` or `manual`, in one call (TRV-50,
 * TRV-51, CL-TRV-04): reads and packs the archive of the direct connection `db`,
 * encrypts it under the backup key, uploads it as `egoscope-backup-<instant>-<kind>.bin`,
 * the instant being the one it takes now and records, and counts it done only once
 * the listing shows it complete at its full size; then records the attempt, journals a
 * stored backup or opens "backup failed" with its cause, and rotates after a stored one.
 * A missing key fails before any read or storage call; a failed attempt leaves nothing
 * half-created in the storage nor half-written in the register, so that the next call
 * starts afresh.
 */
export async function runBackup(db: Database, request: BackupRequest): Promise<BackupOutcome> {
  const { taskRunId, passId } = request;
  const attempt: Attempt = {
    kind: request.kind,
    startedAt: now(),
    ...(taskRunId !== undefined && { taskRunId }),
    ...(passId !== undefined && { passId }),
  };
  const stored = await storedFile(db, request, attempt.startedAt);
  if (!stored.ok) {
    await recordFailure(db, attempt, stored.error);
    return { ok: false, error: { cause: stored.error } };
  }
  const backup = await recordStored(db, attempt, stored.value);
  const rotation = await pruneBackups(db, {
    storage: request.storage,
    context: request.context,
    ...(passId !== undefined && { passId }),
  });
  return { ok: true, backup: { ...backup, inDoubt: rotation.inDoubt } };
}
