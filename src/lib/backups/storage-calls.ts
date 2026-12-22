import 'server-only';

import { record } from '@/lib/journal';
import { withQuota } from '@/lib/quotas';
import { err, ok } from '@/lib/result';

import type {
  BackupStorage,
  BackupStorageError,
  BackupStorageOutcome,
  CallContext,
} from '@/lib/backup-storage';
import type { backups, Database } from '@/lib/db';
import type { Deferred } from '@/lib/quotas';
import type { Result } from '@/lib/result';

/**
 * Why a backup failed, a stored value of the register and the cause of its own
 * "backup failed" incident (operations.md §1.6, CL-TRV-04).
 */
export type BackupFailureCause = NonNullable<typeof backups.$inferSelect.failureCause>;

/** Why a storage call gave no value: the port's error, or the quota guard's deferral. */
type StorageFailure = BackupStorageError | Deferred;

/** The storage and the bounds of the calls an operation makes to it. */
export type StorageAccess = Readonly<{ storage: BackupStorage; context: CallContext }>;

/**
 * What a storage call records in the application's tables beside the call itself, when it
 * is not the usual. `counted_only`: the quota guard counts the call, and a failed one is not
 * journaled, since the call answers the owner at once and keeps no work to try again (TRV-41,
 * TRV-42); `checkStorage` sets it for the round trip of the installation check. `nothing`:
 * the call goes out without the quota guard and a failed one is not journaled, for a call
 * that must read and write no table of the application, the backup taken before a migration
 * while the tables still have the structure of the previous version (TRV-55, CL-TRV-19).
 */
type StorageRecording = 'counted_only' | 'nothing';

/**
 * The access of a storage call inside the module, where `recording` says what the call
 * records. Absent, the call is counted and a failed call is journaled (TRV-41): a caller
 * that says nothing journals, so that a new caller cannot forget the entry. The public
 * requests (`BackupRequest`, `RotationRequest`) are built on `StorageAccess` and never set it.
 */
export type StorageCallAccess = StorageAccess & Readonly<{ recording?: StorageRecording }>;

/** A storage call's access, with the bytes of the file it sends, when it sends one. */
type StorageCallOptions = StorageCallAccess & Readonly<{ bytes?: number }>;

// What one call is expected to use: one request, and the bytes of a file it sends.
const ONE_REQUEST = 1;

/**
 * Whether `error` is a failed call of the backup storage (TRV-41): the service could not be
 * reached or failed, or refused the token the app sent. Another refusal is no failure: a
 * missing configuration refuses before any request, a missing file or container and the
 * provider's rate limit are answers of the service (the quota guard records the limit), and
 * a file above the size limit is refused before it is sent.
 */
function isFailedCall(error: BackupStorageError): boolean {
  return (
    error.kind === 'unavailable' ||
    (error.kind === 'unauthorized' && error.cause === 'token_rejected')
  );
}

/** Journals a failed call of the backup storage in a transaction of its own, which holds no data (TRV-41, TRV-44). */
async function journalFailedCall(db: Database, error: BackupStorageError): Promise<void> {
  await db.transaction(async (tx) =>
    record(tx, {
      messageKey: 'service_call_failed',
      params: { service: 'backup_storage' },
      technicalDetails: { service: 'backup_storage', errorCode: error.kind },
    }),
  );
}

/**
 * `call` made through the quota guard of the backup storage, outside any transaction
 * (TRV-04): its value, or the error that the port answered, or the deferral of a
 * call that a refusal holds back or of a file of `bytes` above the size limit, which
 * is never made (CL-TRV-28). Every call of the backups to the storage passes here. A
 * call that failed (`unavailable`, or `unauthorized` with the cause `token_rejected`) is
 * journaled once as `service_call_failed`, in a transaction of its own after the quota guard
 * recorded the call, and its failure is returned unchanged (TRV-41, TRV-44). The writer is
 * off for an access whose `recording` is `counted_only`, which is the round trip of the
 * installation check alone (TRV-42), and the guard too for one whose `recording` is
 * `nothing`, which is the backup before a migration (TRV-55).
 */
export async function callStorage<T>(
  db: Database,
  { bytes, recording }: StorageCallOptions,
  call: () => Promise<BackupStorageOutcome<T>>,
): Promise<Result<T, StorageFailure>> {
  if (recording === 'nothing') {
    const outcome = await call();
    return outcome.ok ? ok(outcome.value) : err(outcome.error);
  }
  const estimate =
    bytes === undefined ? { requests: ONE_REQUEST } : { requests: ONE_REQUEST, bytes };
  const guarded = await withQuota(
    db,
    { service: 'backupStorage', estimate, priority: false },
    call,
  );
  if (!guarded.ok) {
    return guarded;
  }
  const outcome = guarded.value;
  if (outcome.ok) {
    return ok(outcome.value);
  }
  if (recording === undefined && isFailedCall(outcome.error)) {
    await journalFailedCall(db, outcome.error);
  }
  return err(outcome.error);
}

/**
 * The cause of a backup that `failure` fails (CL-TRV-04): `missing_token` when the
 * storage refuses the app, its configuration or its token missing or rejected;
 * `upload_failed` for a call that the quota guard deferred; `otherwise` for any other.
 */
export function causeOf(
  failure: StorageFailure,
  otherwise: BackupFailureCause,
): BackupFailureCause {
  if (failure.kind === 'unauthorized') {
    return 'missing_token';
  }
  return failure.kind === 'deferred' ? 'upload_failed' : otherwise;
}

/** Where the space is not fit for a file: the step that failed and the cause a backup fails for. */
export type SpaceFailure = Readonly<{ step: 'container' | 'privacy'; cause: BackupFailureCause }>;

/**
 * Checks the space before anything is read or written into it (TRV-47, TRV-50,
 * CL-TRV-04): the container, created the first time, then its privacy; null when the
 * space is fit, or the step that failed and its cause otherwise.
 */
export async function privateSpace(
  db: Database,
  access: StorageCallAccess,
): Promise<SpaceFailure | null> {
  const container = await callStorage(db, access, async () =>
    access.storage.ensureContainer(access.context),
  );
  if (!container.ok) {
    return { step: 'container', cause: causeOf(container.error, 'storage_unreachable') };
  }
  const health = await callStorage(db, access, async () =>
    access.storage.checkHealth(access.context),
  );
  if (!health.ok) {
    return { step: 'privacy', cause: causeOf(health.error, 'storage_unreachable') };
  }
  return health.value.private ? null : { step: 'privacy', cause: 'storage_not_private' };
}

/** Closes `stream` unread. */
async function discard(stream: ReadableStream<Uint8Array>): Promise<void> {
  try {
    await stream.cancel();
  } catch {
    // A stream that broke, as when the connection dropped, has nothing left to close.
  }
}

/** Whether the address of `id` answers that no file is there, the stream of one found being closed. */
async function isUnreachable(
  db: Database,
  id: string,
  access: StorageCallAccess,
): Promise<boolean> {
  const read = await callStorage(db, access, async () =>
    access.storage.download(id, access.context),
  );
  if (read.ok) {
    await discard(read.value);
    return false;
  }
  return read.error.kind === 'not_found';
}

/**
 * The files of `ids` that are gone for good: a new listing no longer holds them and
 * reading each by its address answers that it is not there (CL-TRV-04, backup storage
 * sheet, step 3); the failure of that listing otherwise, which confirms none.
 */
export async function confirmGone(
  db: Database,
  ids: readonly string[],
  access: StorageCallAccess,
): Promise<Result<ReadonlySet<string>, StorageFailure>> {
  const listed = await callStorage(db, access, async () => access.storage.list(access.context));
  if (!listed.ok) {
    return listed;
  }
  const remaining = new Set(listed.value.map((file) => file.id));
  const gone = new Set<string>();
  for (const id of ids) {
    if (!remaining.has(id) && (await isUnreachable(db, id, access))) {
      gone.add(id);
    }
  }
  return ok(gone);
}

/**
 * Deletes every file named `name`, whatever each deletion answers: what a failed attempt
 * left, a half-created file of a broken upload among them (TRV-50, CL-TRV-04). Its name
 * holds the instant of the attempt, so no other attempt wrote it. When it cannot list,
 * the rotation deletes the half-created file of a failed backup later (prune.ts).
 */
export async function removeNamed(
  db: Database,
  name: string,
  access: StorageCallAccess,
): Promise<void> {
  const listed = await callStorage(db, access, async () => access.storage.list(access.context));
  const files = listed.ok ? listed.value.filter((file) => file.name === name) : [];
  for (const file of files) {
    await callStorage(db, access, async () => access.storage.delete(file.id, access.context));
  }
}
