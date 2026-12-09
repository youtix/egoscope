import 'server-only';

import { err, ok } from '@/lib/result';

import { backupKey, encrypt } from './encryption';
import { callStorage, causeOf, privateSpace, removeNamed } from './storage-calls';

import type { BackupFailureCause, StorageAccess } from './storage-calls';
import type { StoredFile } from '@/lib/backup-storage';
import type { Database } from '@/lib/db';
import type { Result } from '@/lib/result';

/** The file of one attempt, to store under its name: the archive it holds, read only once the storage is ready. */
export type BackupFile = StorageAccess &
  Readonly<{ name: string; archive: () => Promise<Uint8Array> }>;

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
