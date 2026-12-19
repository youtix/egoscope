import 'server-only';

import { err, ok } from '@/lib/result';
import { now } from '@/lib/time';

import { backupKey, decrypt, encrypt } from './encryption';
import { compactInstant } from './prune';
import { callStorage, causeOf, confirmGone, privateSpace, removeNamed } from './storage-calls';

import type { BackupFailureCause, StorageAccess, StorageCallAccess } from './storage-calls';
import type { StoredFile } from '@/lib/backup-storage';
import type { Database } from '@/lib/db';
import type { Secret } from '@/lib/env';
import type { Result } from '@/lib/result';

/**
 * A step of the round trip of the installation check, in order (CL-TRV-04): the key,
 * the container, its privacy, writing the test object, reading it back, decrypting it,
 * deleting it, and checking that it is gone.
 */
export type StorageCheckStep =
  'key' | 'container' | 'privacy' | 'write' | 'read' | 'decrypt' | 'delete' | 'gone';

/** A step of the round trip that failed, with the cause a backup would fail for (CL-TRV-04). */
export type StorageCheckFailure = Readonly<{
  ok: false;
  step: StorageCheckStep;
  cause: BackupFailureCause;
}>;

/** What the round trip of the installation check found: the storage fit for backups, or its first failed step. */
export type StorageCheck = Readonly<{ ok: true }> | StorageCheckFailure;

/** The test object: its name, what it holds in clear, its encrypted bytes, and the key. */
type Probe = Readonly<{ name: string; plain: Buffer; bytes: Uint8Array; key: Secret }>;

const PASSED: StorageCheck = { ok: true };

function failed(step: StorageCheckStep, cause: BackupFailureCause): StorageCheckFailure {
  return { ok: false, step, cause };
}

/** The test object of a check made now: a name no backup has, and a text to find again. */
function probeOf(key: Secret): Probe {
  const instant = compactInstant(now());
  const plain = Buffer.from(`Egoscope storage check ${instant}`);
  return { name: `egoscope-check-${instant}.bin`, plain, bytes: encrypt(plain, key), key };
}

/** Writes the test object; a failed upload removes what it left, and gives its step. */
async function write(
  db: Database,
  probe: Probe,
  access: StorageCallAccess,
): Promise<Result<StoredFile, StorageCheckFailure>> {
  const upload = async () => access.storage.upload(probe.name, probe.bytes, access.context);
  const written = await callStorage(db, { ...access, bytes: probe.bytes.byteLength }, upload);
  if (!written.ok) {
    await removeNamed(db, probe.name, access);
    return err(failed('write', causeOf(written.error, 'upload_failed')));
  }
  if (written.value.kind !== 'stored') {
    const cause = written.value.kind === 'not_private' ? 'storage_not_private' : 'upload_failed';
    return err(failed('write', cause));
  }
  return ok(written.value.file);
}

/**
 * The bytes of `stream`; `verification_failed` once they pass `limit`, where it stops
 * reading, and `storage_unreachable` when the stream breaks, as it does when the
 * connection drops or the call's deadline or signal ends it (CL-TRV-04).
 */
async function readAtMost(
  stream: ReadableStream<Uint8Array>,
  limit: number,
): Promise<Result<Uint8Array, BackupFailureCause>> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    let part = await reader.read();
    while (!part.done) {
      size += part.value.byteLength;
      if (size > limit) {
        await reader.cancel();
        return err('verification_failed');
      }
      chunks.push(part.value);
      part = await reader.read();
    }
  } catch {
    return err('storage_unreachable');
  }
  return ok(Buffer.concat(chunks));
}

/** Reads the test object back, no more bytes than were written, and decrypts it to its text; or the step that failed. */
async function readBack(
  db: Database,
  { file, probe }: Readonly<{ file: StoredFile; probe: Probe }>,
  access: StorageCallAccess,
): Promise<StorageCheckFailure | null> {
  const read = await callStorage(db, access, async () =>
    access.storage.download(file.id, access.context),
  );
  if (!read.ok) {
    return failed('read', causeOf(read.error, 'storage_unreachable'));
  }
  const bytes = await readAtMost(read.value, probe.bytes.byteLength);
  if (!bytes.ok) {
    return failed('read', bytes.error);
  }
  const decrypted = decrypt(bytes.value, probe.key);
  return decrypted.ok && probe.plain.equals(decrypted.value)
    ? null
    : failed('decrypt', 'verification_failed');
}

/** Deletes the test object and checks that no listing and no address returns it; or the step that failed. */
async function remove(
  db: Database,
  file: StoredFile,
  access: StorageCallAccess,
): Promise<StorageCheckFailure | null> {
  const deleted = await callStorage(db, access, async () =>
    access.storage.delete(file.id, access.context),
  );
  if (!deleted.ok) {
    return failed('delete', causeOf(deleted.error, 'storage_unreachable'));
  }
  const gone = await confirmGone(db, [file.id], access);
  if (!gone.ok) {
    return failed('gone', causeOf(gone.error, 'storage_unreachable'));
  }
  return gone.value.has(file.id) ? null : failed('gone', 'verification_failed');
}

/**
 * The round trip of the installation check on the backup storage (TRV-47, CL-TRV-04):
 * checks that the backup key is configured and that the space is private, writes an
 * encrypted test object, reads it back and decrypts it, deletes it and verifies that no
 * listing and no address returns it. Each failed step comes with the cause a backup
 * would fail for; the test object is deleted even when reading it back fails. Writes
 * nothing into the backup register and journals nothing, not even a failed call: the
 * owner reads the answer at once and no work is kept to be tried again, so the entry
 * "service call failed", which says it is, would be false of it (TRV-41, TRV-42); the
 * installation check journals its results. Its calls pass through `callStorage` with
 * the writer off (`recording: 'counted_only'`) and are still counted by the quota guard.
 */
export async function checkStorage(db: Database, request: StorageAccess): Promise<StorageCheck> {
  const access: StorageCallAccess = { ...request, recording: 'counted_only' };
  const key = backupKey();
  if (key === null) {
    return failed('key', 'missing_key');
  }
  const unfit = await privateSpace(db, access);
  if (unfit !== null) {
    return failed(unfit.step, unfit.cause);
  }
  const probe = probeOf(key);
  const written = await write(db, probe, access);
  if (!written.ok) {
    return written.error;
  }
  const unread = await readBack(db, { file: written.value, probe }, access);
  const unremoved = await remove(db, written.value, access);
  return unread ?? unremoved ?? PASSED;
}
