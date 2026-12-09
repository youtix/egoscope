import 'server-only';

import { err, ok } from '@/lib/result';
import { now } from '@/lib/time';

import { backupKey, decrypt, encrypt } from './encryption';
import { compactInstant } from './prune';
import { callStorage, causeOf, confirmGone, removeNamed } from './storage-calls';

import type { BackupFailureCause, StorageAccess } from './storage-calls';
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

/** The container, created the first time, found private; or the step that failed. */
async function privateContainer(
  db: Database,
  access: StorageAccess,
): Promise<StorageCheckFailure | null> {
  const container = await callStorage(db, async () =>
    access.storage.ensureContainer(access.context),
  );
  if (!container.ok) {
    return failed('container', causeOf(container.error, 'storage_unreachable'));
  }
  const health = await callStorage(db, async () => access.storage.checkHealth(access.context));
  if (!health.ok) {
    return failed('privacy', causeOf(health.error, 'storage_unreachable'));
  }
  return health.value.private ? null : failed('privacy', 'storage_not_private');
}

/** Writes the test object; a failed upload removes what it left, and gives its step. */
async function write(
  db: Database,
  probe: Probe,
  access: StorageAccess,
): Promise<Result<StoredFile, StorageCheckFailure>> {
  const upload = async () => access.storage.upload(probe.name, probe.bytes, access.context);
  const written = await callStorage(db, upload, probe.bytes.byteLength);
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

/** The bytes of `stream`, or null once they pass `limit`, where it stops reading. */
async function readAtMost(
  stream: ReadableStream<Uint8Array>,
  limit: number,
): Promise<Uint8Array | null> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let part = await reader.read();
  while (!part.done) {
    size += part.value.byteLength;
    if (size > limit) {
      await reader.cancel();
      return null;
    }
    chunks.push(part.value);
    part = await reader.read();
  }
  return Buffer.concat(chunks);
}

/** Reads the test object back, no more bytes than were written, and decrypts it to its text; or the step that failed. */
async function readBack(
  db: Database,
  { file, probe }: Readonly<{ file: StoredFile; probe: Probe }>,
  access: StorageAccess,
): Promise<StorageCheckFailure | null> {
  const read = await callStorage(db, async () => access.storage.download(file.id, access.context));
  if (!read.ok) {
    return failed('read', causeOf(read.error, 'storage_unreachable'));
  }
  const bytes = await readAtMost(read.value, probe.bytes.byteLength);
  if (bytes === null) {
    return failed('read', 'verification_failed');
  }
  const decrypted = decrypt(bytes, probe.key);
  return decrypted.ok && probe.plain.equals(decrypted.value)
    ? null
    : failed('decrypt', 'verification_failed');
}

/** Deletes the test object and checks that no listing and no address returns it; or the step that failed. */
async function remove(
  db: Database,
  file: StoredFile,
  access: StorageAccess,
): Promise<StorageCheckFailure | null> {
  const deleted = await callStorage(db, async () => access.storage.delete(file.id, access.context));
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
 * nothing into the backup register and journals nothing: the installation check
 * journals its results.
 */
export async function checkStorage(db: Database, access: StorageAccess): Promise<StorageCheck> {
  const key = backupKey();
  if (key === null) {
    return failed('key', 'missing_key');
  }
  const unready = await privateContainer(db, access);
  if (unready !== null) {
    return unready;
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
