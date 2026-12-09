import 'server-only';

import { now } from '@/lib/time';

import { archiveEntries } from './archive';
import { backupName, pruneBackups } from './prune';
import { recordFailure, recordStored } from './record';
import { storeBackup } from './store';
import { zip } from './zip';

import type { BackupKind } from './archive';
import type { StoredBackup } from './prune';
import type { Attempt } from './record';
import type { BackupFailureCause, StorageAccess } from './storage-calls';
import type { Database } from '@/lib/db';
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

// One snapshot, so that every file of the archive describes the same instant (TRV-51).
const SNAPSHOT = { isolationLevel: 'repeatable read', accessMode: 'read only' } as const;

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
 * the upload, and packed with its kind in the manifest (operations.md §5.2).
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
 * Makes a full backup of `request.kind`, `weekly` or `manual`, in one call (TRV-50,
 * TRV-51, CL-TRV-04): reads and packs the archive of the direct connection `db`,
 * encrypts it under the backup key, uploads it as `egoscope-backup-<instant>-<kind>.bin`,
 * the instant being the one it takes now and records, and counts it done only once
 * the listing shows it complete at its full size; then records the attempt, journals a
 * stored backup or opens "backup failed" with its cause, and rotates after a stored one.
 * A missing key fails before any read or storage call, and a container that fails or a
 * space that is not private before the read; a failed attempt leaves nothing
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
  const stored = await storeBackup(db, {
    storage: request.storage,
    context: request.context,
    name: backupName(request.kind, attempt.startedAt),
    archive: async () => packArchive(db, request.kind, attempt.startedAt),
  });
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
