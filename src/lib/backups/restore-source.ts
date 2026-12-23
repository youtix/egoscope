import 'server-only';

import { err, ok } from '@/lib/result';

import { decrypt } from './encryption';
import { callStorage } from './storage-calls';
import { partsOf } from './zip';

import type { StorageAccess, StorageCallAccess } from './storage-calls';
import type { BackupStorageError } from '@/lib/backup-storage';
import type { Database } from '@/lib/db';
import type { Secret } from '@/lib/env';
import type { Deferred } from '@/lib/quotas';
import type { Result } from '@/lib/result';

/**
 * Why a file gives no archive to restore (TRV-53, CL-TRV-04): a backup without the key
 * of the deployment configuration; a file that is neither a full export nor a backup; a
 * backup that another key made or that changed since; a backup that the storage does not
 * hold complete under that name; a storage call that failed or that the quota guard held
 * back, or a download cut short.
 */
export type SourceRefusal =
  | Readonly<{ kind: 'missing_key' }>
  | Readonly<{ kind: 'not_an_archive' }>
  | Readonly<{ kind: 'not_authentic' }>
  | Readonly<{ kind: 'backup_not_found'; name: string }>
  | Readonly<{ kind: 'storage_failed'; error: BackupStorageError | Deferred | null }>;

// The first bytes of every ZIP archive, a full export's: the signature of a local file header.
const ZIP_MARK = Buffer.from('PK\u{3}\u{4}', 'latin1');

/**
 * The archive that `file` holds (TRV-53, operations.md §5.1, §5.2, §2.5 step 1): a full
 * export as it is, since it starts as every ZIP archive does; a backup decrypted under
 * `key`, the backup key of the deployment configuration, and authenticated. A backup made
 * under an earlier key is restored with that key in the configuration.
 */
export function archiveOf(file: Uint8Array, key: Secret | null): Result<Uint8Array, SourceRefusal> {
  if (ZIP_MARK.equals(file.subarray(0, ZIP_MARK.byteLength))) {
    return ok(file);
  }
  if (key === null) {
    return err({ kind: 'missing_key' });
  }
  const decrypted = decrypt(file, key);
  if (decrypted.ok) {
    return decrypted;
  }
  return err({ kind: decrypted.error === 'not_a_backup' ? 'not_an_archive' : 'not_authentic' });
}

/** The bytes of `stream`, read to its end, or null when it breaks off. */
async function bytesOf(stream: ReadableStream<Uint8Array>): Promise<Uint8Array | null> {
  const parts: Uint8Array[] = [];
  try {
    for await (const part of partsOf(stream)) {
      parts.push(part);
    }
  } catch {
    return null;
  }
  return Buffer.concat(parts);
}

/**
 * The backup file named `name`, downloaded whole from the backup storage as a stream
 * (TRV-53, CL-TRV-04, ADR 0018), each call through the quota guard of `db`, which counts
 * it and holds back one that a refusal defers (TRV-04, CL-TRV-28): the listing finds the
 * complete file of that name, and the download reads it to its end. A failed call is not
 * journaled (TRV-41, TRV-42): the command answers the person who runs it at once and keeps
 * no work to try again, so the entry "service call failed" would be false of it.
 */
export async function downloadBackup(
  db: Database,
  access: StorageAccess,
  name: string,
): Promise<Result<Uint8Array, SourceRefusal>> {
  const { storage, context } = access;
  const counted: StorageCallAccess = { ...access, recording: 'counted_only' };
  const listed = await callStorage(db, counted, async () => storage.list(context));
  if (!listed.ok) {
    return err({ kind: 'storage_failed', error: listed.error });
  }
  const file = listed.value.find((candidate) => candidate.name === name && candidate.complete);
  if (file === undefined) {
    return err({ kind: 'backup_not_found', name });
  }
  const download = await callStorage(db, counted, async () => storage.download(file.id, context));
  if (!download.ok) {
    return err({ kind: 'storage_failed', error: download.error });
  }
  const bytes = await bytesOf(download.value);
  return bytes === null ? err({ kind: 'storage_failed', error: null }) : ok(bytes);
}
