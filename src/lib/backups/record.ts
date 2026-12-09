import 'server-only';

import { backups } from '@/lib/db';
import { close, open } from '@/lib/incidents';
import { record } from '@/lib/journal';
import { now } from '@/lib/time';

import type { BackupKind } from './archive';
import type { StoredBackup } from './prune';
import type { BackupFailureCause } from './storage-calls';
import type { StoredFile } from '@/lib/backup-storage';
import type { Database } from '@/lib/db';
import type { EpochMs } from '@/lib/time';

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
