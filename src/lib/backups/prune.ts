import 'server-only';

import { and, desc, eq, inArray, isNotNull, isNull, notInArray, sql } from 'drizzle-orm';

import { backups } from '@/lib/db';
import { close, open } from '@/lib/incidents';
import { getParam, getParams } from '@/lib/params';
import { now, parseTimestamp, toEpochMs } from '@/lib/time';

import { isFirstPass } from './prune-first-pass';
import { callStorage, confirmGone } from './storage-calls';

import type { BackupKind } from './archive';
import type { BackupFailureCause, StorageAccess } from './storage-calls';
import type { StoredFile } from '@/lib/backup-storage';
import type { Database, Transaction } from '@/lib/db';
import type { EpochMs } from '@/lib/time';

/** A backup that the register holds as stored: its creation instant names it, as its file's name does (CL-DSN-07). */
export type StoredBackup = Readonly<{
  id: number;
  kind: BackupKind;
  startedAt: EpochMs;
  objectName: string;
  sizeBytes: number | null;
}>;

/**
 * The backup register: the backups stored, newest first, and whether it is in doubt,
 * a rotation having failed to delete or to verify the deletion of one (CL-DSN-07).
 */
export type BackupRegister = Readonly<{ inDoubt: boolean; backups: readonly StoredBackup[] }>;

/** The latest backup attempt, done or failed, as the status screen shows it (TRV-50). */
export type BackupAttempt = Readonly<{
  kind: BackupKind;
  status: 'done' | 'failed';
  startedAt: EpochMs;
  finishedAt: EpochMs | null;
  sizeBytes: number | null;
  failureCause: BackupFailureCause | null;
}>;

/** What a rotation did: the register rows it aligned with the listing, the files it deleted, and the doubt it leaves. */
export type Rotation = Readonly<{ aligned: number; deleted: number; inDoubt: boolean }>;

/** A rotation's storage, and the pass it runs in, whose facts its incident emits. */
export type RotationRequest = StorageAccess & Readonly<{ passId?: string }>;

/** A complete backup file of the listing, with the creation instant and the kind its name gives. */
type ListedBackup = StoredFile & Readonly<{ kind: BackupKind; startedAt: EpochMs }>;

// The backup interval in days: a week, or one day when the backup runs every day (CL-DSN-07).
const WEEK_DAYS = 7;
const DAILY_DAYS = 1;
// The name of a backup file: its creation instant in UTC to the second, then its kind
// (operations.md §5.2).
const PREFIX = 'egoscope-backup-';
const NAME =
  /^egoscope-backup-(?<year>\d{4})(?<month>\d{2})(?<day>\d{2})T(?<hour>\d{2})(?<minute>\d{2})(?<second>\d{2})Z-(?<kind>[a-z_]+)\.bin$/u;
const ISO_SECONDS = 19;
const KINDS: readonly string[] = backups.kind.enumValues;
const VERIFICATION_FAILED = { kind: 'backup_failed', cause: 'verification_failed' } as const;

const isKind = (value: string): value is BackupKind => KINDS.includes(value);

/** `instant` in UTC to the second, in the basic form of ISO 8601 that file names use: `YYYYMMDDTHHMMSSZ`. */
export function compactInstant(instant: EpochMs): string {
  const seconds = new Date(instant).toISOString().slice(0, ISO_SECONDS);
  return `${seconds.replaceAll(/[-:]/gu, '')}Z`;
}

/** The name of the file of a backup of `kind` created at `startedAt`: `egoscope-backup-<YYYYMMDDTHHMMSSZ>-<kind>.bin` (CL-TRV-04). */
export function backupName(kind: BackupKind, startedAt: EpochMs): string {
  return `${PREFIX}${compactInstant(startedAt)}-${kind}.bin`;
}

/**
 * The creation instant and the kind that the name of `file` gives, its instant read in
 * the extended form that `parseTimestamp` reads, or null when it does not name a backup:
 * another name is left whole by the replacements, and is no kind.
 */
function backupOf(file: StoredFile): ListedBackup | null {
  const kind = file.name.replace(NAME, '$<kind>');
  const instant = file.name.replace(NAME, '$<year>-$<month>-$<day>T$<hour>:$<minute>:$<second>Z');
  const parsed = parseTimestamp(instant);
  return isKind(kind) && parsed.ok && parsed.timestamp.kind === 'instant'
    ? { ...file, kind, startedAt: parsed.timestamp.at }
    : null;
}

/** The complete backup files of `files`, newest first: a half-created file or another name is no backup (TRV-50). */
function listedBackups(files: readonly StoredFile[]): readonly ListedBackup[] {
  return files
    .flatMap((file) => (file.complete ? (backupOf(file) ?? []) : []))
    .toSorted((left, right) => right.startedAt - left.startedAt);
}

// The rows of the backups stored: done, and not deleted.
const STORED = and(eq(backups.status, 'done'), isNull(backups.deletedAt));

/** Whether the register is in doubt: a stored backup whose deletion failed or was not verified (CL-DSN-07). */
async function isInDoubt(db: Database | Transaction): Promise<boolean> {
  const [row] = await db
    .select({ id: backups.id })
    .from(backups)
    .where(and(STORED, isNotNull(backups.deletionFailedAt)))
    .limit(1);
  return row !== undefined;
}

/**
 * The backup register (CL-DSN-07, CL-TRV-04): every backup stored, newest first, a
 * failed or unverified deletion included, and whether it is in doubt, which the purge
 * of the withdrawal ledger reads before it erases a fingerprint.
 */
export async function storedBackups(db: Database): Promise<BackupRegister> {
  const rows = await db
    .select({
      id: backups.id,
      kind: backups.kind,
      startedAt: backups.startedAt,
      // A stored row has its file's name (`backups_done_check`).
      objectName: sql<string>`${backups.objectName}`,
      sizeBytes: backups.sizeBytes,
      deletionFailedAt: backups.deletionFailedAt,
    })
    .from(backups)
    .where(STORED)
    .orderBy(desc(backups.startedAt));
  const stored = rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    startedAt: toEpochMs(row.startedAt.getTime()),
    objectName: row.objectName,
    sizeBytes: row.sizeBytes,
  }));
  return { inDoubt: rows.some((row) => row.deletionFailedAt !== null), backups: stored };
}

/** The latest backup attempt, done or failed, with its kind, instants, size and cause, or null before the first (TRV-50). */
export async function lastBackup(db: Database | Transaction): Promise<BackupAttempt | null> {
  const [row] = await db
    .select({
      kind: backups.kind,
      status: backups.status,
      startedAt: backups.startedAt,
      finishedAt: backups.finishedAt,
      sizeBytes: backups.sizeBytes,
      failureCause: backups.failureCause,
    })
    .from(backups)
    .orderBy(desc(backups.startedAt))
    .limit(1);
  return row === undefined
    ? null
    : {
        ...row,
        startedAt: toEpochMs(row.startedAt.getTime()),
        finishedAt: row.finishedAt === null ? null : toEpochMs(row.finishedAt.getTime()),
      };
}

/**
 * The fingerprint horizon in whole days, read from the values in force (CL-DSN-07):
 * `backups.kept` times the backup interval, 7 days, or 1 when `backups.weekday` is
 * `every_day`. The purge computes its cutoff from its own instant.
 */
export async function fingerprintHorizon(db: Database): Promise<number> {
  const values = await getParams(db);
  const interval = values.get('backups.weekday') === 'every_day' ? DAILY_DAYS : WEEK_DAYS;
  return values.get('backups.kept') * interval;
}

/** Marks in doubt the stored backups beyond the newest `kept`, which a rotation that cannot list meant to delete. */
async function markBeyond(tx: Transaction, kept: number): Promise<void> {
  const beyond = tx
    .select({ id: backups.id })
    .from(backups)
    .where(STORED)
    .orderBy(desc(backups.startedAt))
    .offset(kept);
  await tx
    .update(backups)
    .set({ deletionFailedAt: new Date(now()) })
    .where(inArray(backups.id, beyond));
}

/**
 * Aligns the register with the listing (operations.md §2.3): a row from its name for a
 * listed backup it lacks, `deleted_at` on a stored row whose file is gone, and no doubt
 * left on a row within the newest `kept`. Returns how many rows it wrote or marked gone.
 */
async function align(
  tx: Transaction,
  listed: readonly ListedBackup[],
  kept: number,
): Promise<number> {
  const stored = await tx.select({ name: backups.objectName }).from(backups).where(STORED);
  const known = new Set(stored.map((row) => row.name));
  const added = listed
    .filter((file) => !known.has(file.name))
    .map((file) => ({
      kind: file.kind,
      status: 'done' as const,
      startedAt: new Date(file.startedAt),
      objectName: file.name,
      sizeBytes: file.sizeBytes,
    }));
  if (added.length > 0) {
    await tx.insert(backups).values(added);
  }
  const names = listed.map((file) => file.name);
  const gone = await tx
    .update(backups)
    .set({ deletedAt: new Date(now()) })
    .where(and(STORED, notInArray(backups.objectName, names)))
    .returning({ id: backups.id });
  const keptNames = names.slice(0, kept);
  await tx
    .update(backups)
    .set({ deletionFailedAt: null })
    .where(and(STORED, inArray(backups.objectName, keptNames)));
  return added.length + gone.length;
}

/**
 * Records what the deletions of `beyond` came to (CL-TRV-04, CL-DSN-07): `deleted_at` on
 * each one confirmed gone, `deletion_failed_at` on the others, which leaves the register
 * in doubt and opens "backup failed" with the cause `verification_failed`. A register
 * without doubt closes that cause, unless the latest attempt failed for it: only the
 * next stored backup answers for a stored file that the listing did not show complete.
 */
async function settle(
  tx: Transaction,
  outcome: Readonly<{ beyond: readonly string[]; gone: ReadonlySet<string> }>,
  passId: string | undefined,
): Promise<Pick<Rotation, 'inDoubt'>> {
  const at = new Date(now());
  const unverified = outcome.beyond.filter((name) => !outcome.gone.has(name));
  await tx
    .update(backups)
    .set({ deletedAt: at })
    .where(and(STORED, inArray(backups.objectName, [...outcome.gone])));
  await tx
    .update(backups)
    .set({ deletionFailedAt: at })
    .where(and(STORED, inArray(backups.objectName, unverified)));
  if (await isInDoubt(tx)) {
    await open(tx, VERIFICATION_FAILED, passId);
    return { inDoubt: true };
  }
  const latest = await lastBackup(tx);
  if (latest?.failureCause !== 'verification_failed') {
    await close(tx, VERIFICATION_FAILED, passId);
  }
  return { inDoubt: false };
}

/**
 * Deletes what failed attempts left behind (TRV-50, CL-TRV-04), whatever each deletion
 * answers, the next rotation trying again: each incomplete file named as the backup of
 * a failed attempt, and each file, complete or not, of an attempt that failed its
 * verification, which uploaded that file itself. A file is named by the kind and the
 * creation instant of its attempt, never by the end of the attempt. A complete file that
 * another failed attempt names is kept: a listing that failed after a stored upload, or a
 * name taken by a stored backup of the same second. A file whose name a stored backup
 * holds is never deleted here, so that no listing it was left out of marks that backup
 * gone. An attempt in progress has no row yet, so its upload is left alone. Returns the
 * listing without the files it meant to delete, so that none of them counts as a backup.
 */
async function removeAbandoned(
  db: Database,
  files: readonly StoredFile[],
  access: StorageAccess,
): Promise<readonly StoredFile[]> {
  const failed = await db
    .select({ kind: backups.kind, startedAt: backups.startedAt, cause: backups.failureCause })
    .from(backups)
    .where(eq(backups.status, 'failed'));
  const stored = await db.select({ name: backups.objectName }).from(backups).where(STORED);
  const held = new Set(stored.map((row) => row.name));
  const attempts = failed.map((row) => ({
    name: backupName(row.kind, toEpochMs(row.startedAt.getTime())),
    cause: row.cause,
  }));
  const named = new Set(attempts.map((attempt) => attempt.name));
  const unverified = new Set(
    attempts
      .filter((attempt) => attempt.cause === 'verification_failed')
      .map((attempt) => attempt.name),
  );
  const abandoned = files.filter(
    (file) =>
      !held.has(file.name) && (file.complete ? unverified.has(file.name) : named.has(file.name)),
  );
  for (const file of abandoned) {
    await callStorage(db, access, async () => access.storage.delete(file.id, access.context));
  }
  return files.filter((file) => !abandoned.includes(file));
}

/** Deletes each file of `beyond`, then confirms which are gone, by their names; none when the new listing fails. */
async function deleteBeyond(
  db: Database,
  beyond: readonly ListedBackup[],
  access: StorageAccess,
): Promise<ReadonlySet<string>> {
  if (beyond.length === 0) {
    return new Set();
  }
  for (const file of beyond) {
    await callStorage(db, access, async () => access.storage.delete(file.id, access.context));
  }
  const gone = await confirmGone(
    db,
    beyond.map((file) => file.id),
    access,
  );
  const goneIds = gone.ok ? gone.value : new Set<string>();
  return new Set(beyond.filter((file) => goneIds.has(file.id)).map((file) => file.name));
}

/**
 * The rotation by count (TRV-50, CL-TRV-04, operations.md §2.3), after each stored
 * backup and at the daily purge: the listing decides. It aligns the register with
 * it, keeps the newest `backups.kept` listed backups, all kinds counted together and
 * none deleted for its age, deletes every other one and confirms each deletion by a
 * new listing and by its address. A failed or unverified deletion, or a listing that
 * fails, which marks the stored backups beyond the count, leaves the backup in the
 * register as stored, the register in doubt, and opens "backup failed" with the cause
 * `verification_failed`; a rotation that leaves no doubt closes it (CL-DSN-07). It first
 * deletes what failed attempts left behind and their own removal missed, none of it counted.
 * A listing that finds no container while the register holds no stored backup is no failure:
 * nothing is stored or expected, so the rotation writes nothing (TRV-45, CL-TRV-04).
 */
export async function pruneBackups(db: Database, request: RotationRequest): Promise<Rotation> {
  const kept = await getParam(db, 'backups.kept');
  const listing = await callStorage(db, request, async () => request.storage.list(request.context));
  if (!listing.ok) {
    if (await isFirstPass(db, listing.error, STORED)) {
      return { aligned: 0, deleted: 0, inDoubt: false };
    }
    await db.transaction(async (tx) => {
      await markBeyond(tx, kept);
      await open(tx, VERIFICATION_FAILED, request.passId);
    });
    return { aligned: 0, deleted: 0, inDoubt: await isInDoubt(db) };
  }
  const listed = listedBackups(await removeAbandoned(db, listing.value, request));
  const aligned = await db.transaction(async (tx) => align(tx, listed, kept));
  const beyond = listed.slice(kept);
  const gone = await deleteBeyond(db, beyond, request);
  const beyondNames = beyond.map((file) => file.name);
  const settled = await db.transaction(async (tx) =>
    settle(tx, { beyond: beyondNames, gone }, request.passId),
  );
  return { aligned, deleted: gone.size, inDoubt: settled.inDoubt };
}
