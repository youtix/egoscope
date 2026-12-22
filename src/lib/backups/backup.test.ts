import { inflateRawSync } from 'node:zlib';

import { and, asc, eq } from 'drizzle-orm';
import { beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { z } from 'zod';

import { createFakeBackupStorage } from '@/lib/backup-storage';
import {
  backups,
  createTestDatabase,
  incidents,
  journalEntries,
  outboxFacts,
  parameterOverrides,
  quotaUsage,
  taskRuns,
} from '@/lib/db';
import { parseServerEnv } from '@/lib/env';
import { DATABASE_TEST_TIMEOUT_MS } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { decrypt } from './encryption';

import type { BackupStorage, FakeBackupStorage, StoredFile } from '@/lib/backup-storage';
import type { Database } from '@/lib/db';
import type { Secret } from '@/lib/env';
import type { FixedClock } from '@/lib/time';

// Monday 16 November 2026, 04:00:00.250 UTC: the instant of the first backup.
const AT = toEpochMs(Date.UTC(2026, 10, 16, 4, 0, 0, 250));
const HOUR_MS = 3_600_000;
const WEEK_MS = 7 * 24 * HOUR_MS;
const KEY_TEXT = Buffer.alloc(32, 3).toString('base64');
const OTHER_KEY_TEXT = Buffer.alloc(32, 4).toString('base64');
// What the encryption adds to an archive: the mark, the nonce and the tag (operations.md §5.2).
const ENCRYPTION_BYTES = 16 + 12 + 16;
const MAX_FILE_BYTES = 50_000_000;
const CONTEXT = { deadline: toEpochMs(AT + 30 * WEEK_MS), signal: new AbortController().signal };
const UNAVAILABLE = { kind: 'unavailable' } as const;
const WEEKLY_NAME = 'egoscope-backup-20261116T040000Z-weekly.bin';
const ARCHIVE = new TextEncoder().encode('PK the archive of a test');
const PASS_ID = '9c4d2e81-3f5a-4b7c-a1d6-0e8f2b3c4d5e';
// The zip layout that the archive writes (zip.ts): no extra field, no comment.
const END_RECORD_BYTES = 22;
const CENTRAL_HEADER_BYTES = 46;
const LOCAL_HEADER_BYTES = 30;
// 04:00:00 and 16 November 2026 in the DOS form of a zip header (hours << 11; years since 1980 << 9, month << 5, day).
const DOS_TIME = 4 << 11;
const DOS_DATE = ((2026 - 1980) << 9) | (11 << 5) | 16;
const STORING_CAUSES = [
  'missing_key',
  'missing_token',
  'storage_not_private',
  'storage_unreachable',
  'upload_failed',
] as const;

/** The backup key that the configuration gives for `text`. */
function keyOf(text: string): Secret {
  const env = parseServerEnv({ BACKUP_ENCRYPTION_KEY: text });
  if (!env.ok || env.env.BACKUP_ENCRYPTION_KEY === undefined) {
    throw new Error('The test key is not a valid backup key.');
  }
  return env.env.BACKUP_ENCRYPTION_KEY;
}

/** The backup modules, over a configuration whose backup key is `key`, or none. */
async function load(key: string) {
  vi.resetModules();
  vi.stubEnv('BACKUP_ENCRYPTION_KEY', key);
  return {
    backup: await import('./backup'),
    prune: await import('./prune'),
    attempt: await import('./attempt'),
  };
}

/** The entries of the ZIP archive `archive`, in the order of its central directory, each with the offset of its central header. */
function centralEntries(archive: Uint8Array): ReadonlyMap<string, number> {
  const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength);
  const decoder = new TextDecoder();
  const end = archive.byteLength - END_RECORD_BYTES;
  const entries = new Map<string, number>();
  let at = view.getUint32(end + 16, true);
  for (let index = 0; index < view.getUint16(end + 10, true); index += 1) {
    const nameAt = at + CENTRAL_HEADER_BYTES;
    const nameEnd = nameAt + view.getUint16(at + 28, true);
    entries.set(decoder.decode(archive.subarray(nameAt, nameEnd)), at);
    at = nameEnd;
  }
  return entries;
}

/** The text of the entry `name` of the ZIP archive `archive`, found through its central directory. */
function entryText(archive: Uint8Array, name: string): string {
  const at = centralEntries(archive).get(name);
  if (at === undefined) {
    return '';
  }
  const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength);
  const local = view.getUint32(at + 42, true);
  const start = local + LOCAL_HEADER_BYTES + view.getUint16(local + 26, true);
  const deflated = archive.subarray(start, start + view.getUint32(at + 20, true));
  return new TextDecoder().decode(inflateRawSync(deflated));
}

/** The keys and values of the manifest of the ZIP archive `archive`. */
function manifestOf(archive: Uint8Array): ReadonlyMap<string, unknown> {
  const manifest = z
    .record(z.string(), z.unknown())
    .parse(JSON.parse(entryText(archive, 'manifest.json')));
  return new Map(Object.entries(manifest));
}

/** The files that `storage` lists. */
async function listedFiles(storage: BackupStorage): Promise<readonly StoredFile[]> {
  const listed = await storage.list(CONTEXT);
  if (!listed.ok) {
    throw new Error(`The storage cannot be listed: ${listed.error.kind}.`);
  }
  return listed.value;
}

/** The files that `storage` lists, by name, size and completeness. */
async function filesOf(storage: BackupStorage) {
  const files = await listedFiles(storage);
  return files.map(({ name, sizeBytes, complete }) => ({ name, sizeBytes, complete }));
}

/** The names of the files that `storage` lists. */
async function namesOf(storage: BackupStorage): Promise<readonly string[]> {
  const files = await listedFiles(storage);
  return files.map((file) => file.name);
}

/** The bytes of the file named `name` of `storage`. */
async function contentOf(storage: BackupStorage, name: string): Promise<Uint8Array> {
  const files = await listedFiles(storage);
  const file = files.find((listed) => listed.name === name);
  const read = await storage.download(file?.id ?? '', CONTEXT);
  if (!read.ok) {
    throw new Error(`The file ${name} cannot be read.`);
  }
  return new Uint8Array(await new Response(read.value).arrayBuffer());
}

/** The archive that the backup file `file` holds, decrypted with the test key. */
function openedArchive(file: Uint8Array): Uint8Array {
  const opened = decrypt(file, keyOf(KEY_TEXT));
  if (!opened.ok) {
    throw new Error(`The backup does not decrypt: ${opened.error}.`);
  }
  return opened.value;
}

async function registerOf(db: Database) {
  return db
    .select({
      kind: backups.kind,
      status: backups.status,
      startedAt: backups.startedAt,
      finishedAt: backups.finishedAt,
      objectName: backups.objectName,
      sizeBytes: backups.sizeBytes,
      failureCause: backups.failureCause,
      deletedAt: backups.deletedAt,
      deletionFailedAt: backups.deletionFailedAt,
    })
    .from(backups)
    .orderBy(asc(backups.id));
}

async function openCauses(db: Database): Promise<readonly string[]> {
  const rows = await db
    .select({ cause: incidents.causeKey })
    .from(incidents)
    .where(and(eq(incidents.kind, 'backup_failed'), eq(incidents.status, 'open')))
    .orderBy(asc(incidents.causeKey));
  return rows.map((row) => row.cause);
}

async function journalOf(db: Database) {
  return db
    .select({ messageKey: journalEntries.messageKey, taskRunId: journalEntries.taskRunId })
    .from(journalEntries)
    .orderBy(asc(journalEntries.id));
}

/** The message keys of the journal entries, oldest first. */
async function messagesOf(db: Database): Promise<readonly string[]> {
  const entries = await journalOf(db);
  return entries.map((entry) => entry.messageKey);
}

describe('a backup', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let clock: FixedClock;
  let fake: FakeBackupStorage;
  let modules: Awaited<ReturnType<typeof load>>;

  beforeAll(async () => {
    modules = await load(KEY_TEXT);
  }, DATABASE_TEST_TIMEOUT_MS);

  beforeEach(async () => {
    clock = fixedClock(AT);
    onTestFinished(installFakeClock(clock));
    const database = await createTestDatabase();
    onTestFinished(database.close);
    db = database.db;
    fake = createFakeBackupStorage({ maxFileBytes: MAX_FILE_BYTES });
  }, DATABASE_TEST_TIMEOUT_MS);

  const run = async (storage: BackupStorage = fake) =>
    modules.backup.runBackup(db, { kind: 'weekly', storage, context: CONTEXT });
  const causeOf = async (storage: BackupStorage = fake) => {
    const outcome = await run(storage);
    return outcome.ok ? 'stored' : outcome.error.cause;
  };
  const keepOne = async () => {
    await db
      .insert(parameterOverrides)
      .values({ parameterKey: 'backups.kept', value: 1, changedAt: new Date(AT) });
  };

  it('[TRV-50] [TRV-51] [CL-TRV-04] packs, encrypts and stores every table in one call, as one file named by its instant and kind, which only the key decrypts', async () => {
    const packed = new Uint8Array(await modules.backup.packArchive(db, 'weekly', AT));

    const outcome = await run();

    const stored = await contentOf(fake, WEEKLY_NAME);
    const archive = openedArchive(stored);
    const sizeBytes = archive.byteLength + ENCRYPTION_BYTES;
    const [row] = await db.select({ id: backups.id }).from(backups);
    const manifest = manifestOf(archive);
    const header = new DataView(archive.buffer, archive.byteOffset, LOCAL_HEADER_BYTES);
    // The tables are read after the storage checks, whose use of the quota the archive
    // holds, so the archive packed before the call gives its entries, not its bytes.
    expect({
      files: await filesOf(fake),
      entries: [...centralEntries(archive).keys()],
      otherKey: decrypt(stored, keyOf(OTHER_KEY_TEXT)),
      manifest: [manifest.get('exported_at'), manifest.get('backup_kind')],
      stamp: [header.getUint16(10, true), header.getUint16(12, true)],
    }).toStrictEqual({
      files: [{ name: WEEKLY_NAME, sizeBytes, complete: true }],
      entries: [...centralEntries(packed).keys()],
      otherKey: { ok: false, error: 'not_authentic' },
      manifest: ['2026-11-16T04:00:00.250Z', 'weekly'],
      // 04:00:00 and 16 November 2026, the instant of the attempt in the first local header.
      stamp: [DOS_TIME, DOS_DATE],
    });
    expect(outcome).toStrictEqual({
      ok: true,
      backup: {
        id: row?.id,
        kind: 'weekly',
        startedAt: AT,
        objectName: WEEKLY_NAME,
        sizeBytes,
        inDoubt: false,
      },
    });
    expect(await registerOf(db)).toStrictEqual([
      {
        kind: 'weekly',
        status: 'done',
        startedAt: new Date(AT),
        finishedAt: new Date(AT),
        objectName: WEEKLY_NAME,
        sizeBytes,
        failureCause: null,
        deletedAt: null,
        deletionFailedAt: null,
      },
    ]);
    expect(await journalOf(db)).toStrictEqual([{ messageKey: 'backup_stored', taskRunId: null }]);
  });

  it('[TRV-50] [CL-TRV-04] stores a manual backup under its kind, and journals it with the run it belongs to', async () => {
    const [taskRun] = await db
      .insert(taskRuns)
      .values({ taskKey: 'backup', trigger: 'on_demand', dueAt: new Date(AT) })
      .returning({ id: taskRuns.id });
    const name = 'egoscope-backup-20261116T040000Z-manual.bin';

    const outcome = await modules.backup.runBackup(db, {
      kind: 'manual',
      storage: fake,
      context: CONTEXT,
      taskRunId: taskRun?.id ?? 0,
      passId: PASS_ID,
    });

    const stored = await contentOf(fake, name);
    expect(outcome).toMatchObject({ ok: true, backup: { kind: 'manual', objectName: name } });
    const manifest = manifestOf(openedArchive(stored));
    expect(manifest.get('backup_kind')).toBe('manual');
    expect(await journalOf(db)).toStrictEqual([
      { messageKey: 'backup_stored', taskRunId: taskRun?.id },
    ]);
  });

  it('[TRV-50] [CL-TRV-04] fails at once with the cause missing_key when the backup key is missing, without any storage call', async () => {
    const withoutKey = await load('');
    const transactions = vi.spyOn(db, 'transaction');

    const outcome = await withoutKey.backup.runBackup(db, {
      kind: 'weekly',
      storage: fake,
      context: CONTEXT,
    });

    expect(outcome).toStrictEqual({ ok: false, error: { cause: 'missing_key' } });
    // The record of the failure alone: no snapshot of the tables was read.
    expect(transactions).toHaveBeenCalledOnce();
    expect({
      storage: await fake.list(CONTEXT),
      quotaUsage: await db.select().from(quotaUsage),
      journal: await messagesOf(db),
    }).toMatchObject({
      storage: { ok: false, error: { kind: 'not_found' } },
      quotaUsage: [],
      journal: ['incident_opened'],
    });
    expect(await registerOf(db)).toStrictEqual([
      {
        kind: 'weekly',
        status: 'failed',
        startedAt: new Date(AT),
        finishedAt: new Date(AT),
        objectName: null,
        sizeBytes: null,
        failureCause: 'missing_key',
        deletedAt: null,
        deletionFailedAt: null,
      },
    ]);
    expect(await openCauses(db)).toStrictEqual(['missing_key']);
  });

  it('[TRV-50] [CL-TRV-04] gives each failed storing its cause, records it once, and opens one "backup failed" incident per cause', async () => {
    const scripts: readonly ((storage: FakeBackupStorage) => void)[] = [
      (storage) => storage.setAccess('not_configured'),
      (storage) => storage.setAccess('token_expired'),
      (storage) => storage.failNext('ensureContainer', UNAVAILABLE),
      (storage) => storage.setPrivate(false),
      (storage) => storage.failNext('upload', UNAVAILABLE),
      (storage) => storage.failNext('list', UNAVAILABLE),
    ];
    const causes: string[] = [];
    for (const script of scripts) {
      clock.advance(HOUR_MS);
      const storage = createFakeBackupStorage({ maxFileBytes: MAX_FILE_BYTES });
      script(storage);
      causes.push(await causeOf(storage));
    }
    clock.advance(HOUR_MS);
    const taken = 'egoscope-backup-20261116T110000Z-weekly.bin';
    await fake.ensureContainer(CONTEXT);
    await fake.upload(taken, ARCHIVE, CONTEXT);
    causes.push(await causeOf());

    expect(causes).toStrictEqual([
      'missing_token',
      'missing_token',
      'storage_unreachable',
      'storage_not_private',
      'upload_failed',
      'storage_unreachable',
      'upload_failed',
    ]);
    const register = await registerOf(db);
    expect(register.map((row) => [row.status, row.failureCause, row.objectName])).toStrictEqual(
      causes.map((cause) => ['failed', cause, null]),
    );
    expect(await openCauses(db)).toStrictEqual([
      'missing_token',
      'storage_not_private',
      'storage_unreachable',
      'upload_failed',
    ]);
    // A failed call is journaled once: a rejected token, an unreachable container, upload and listing.
    const journal = await messagesOf(db);
    expect(journal.join(',')).toBe(
      'incident_opened,service_call_failed,service_call_failed,incident_opened,incident_opened,service_call_failed,incident_opened,service_call_failed',
    );
    expect(await filesOf(fake)).toStrictEqual([
      { name: taken, sizeBytes: ARCHIVE.byteLength, complete: true },
    ]);
  });

  it('[TRV-50] [CL-TRV-04] leaves no half-created file of an interrupted upload nor any stored row, and the next call stores the backup afresh', async () => {
    fake.interruptNextUpload();

    const failed = await run();
    const failedRows = await registerOf(db);
    const afterFailure = {
      files: await filesOf(fake),
      register: failedRows.map((row) => [row.status, row.failureCause]),
      open: await openCauses(db),
    };
    clock.advance(HOUR_MS);
    const retried = await run();

    expect(failed).toStrictEqual({ ok: false, error: { cause: 'upload_failed' } });
    expect(afterFailure).toStrictEqual({
      files: [],
      register: [['failed', 'upload_failed']],
      open: ['upload_failed'],
    });
    expect(retried).toMatchObject({ ok: true, backup: { inDoubt: false } });
    expect(await filesOf(fake)).toMatchObject([
      { name: 'egoscope-backup-20261116T050000Z-weekly.bin', complete: true },
    ]);
    expect(await openCauses(db)).toStrictEqual([]);
  });

  it('[CL-TRV-04] [CL-TRV-28] goes through the quota guard: each request counted, and a call that a refusal holds back fails the backup as upload_failed', async () => {
    await run();
    const counted = await db
      .select({ used: quotaUsage.used })
      .from(quotaUsage)
      .where(eq(quotaUsage.limitKey, 'quotas.backupStorage.requestsPerHour'));
    clock.advance(HOUR_MS);
    fake.failNext('ensureContainer', { kind: 'rate_limited' }, toEpochMs(AT + 3 * HOUR_MS));

    const refused = await causeOf();
    clock.advance(HOUR_MS);
    const held = await causeOf();

    expect(counted).toStrictEqual([{ used: 6 }]);
    expect([refused, held]).toStrictEqual(['storage_unreachable', 'upload_failed']);
  });

  it('[CA-TRV-29] [TRV-50] with eight backups kept, makes a new weekly backup out of the database, journals it, and deletes the oldest', async () => {
    const earlier: string[] = [];
    for (let week = 0; week < 8; week += 1) {
      earlier.push(await causeOf());
      clock.advance(WEEK_MS);
    }
    const before = await namesOf(fake);

    const outcome = await run();

    const ninth = 'egoscope-backup-20270111T040000Z-weekly.bin';
    const register = await registerOf(db);
    const messages = await messagesOf(db);
    expect({ earlier, before: before.length, first: before[0] }).toStrictEqual({
      earlier: Array.from({ length: 8 }, () => 'stored'),
      before: 8,
      first: WEEKLY_NAME,
    });
    expect(outcome).toMatchObject({ ok: true, backup: { objectName: ninth, inDoubt: false } });
    expect(await namesOf(fake)).toStrictEqual([...before.slice(1), ninth]);
    expect(register.map((row) => row.deletedAt)).toStrictEqual([
      new Date(AT + 8 * WEEK_MS),
      ...Array.from({ length: 8 }, () => null),
    ]);
    expect(messages.filter((key) => key === 'backup_stored')).toHaveLength(9);
  });

  it('[CL-TRV-04] [CL-DSN-07] closes the five storing causes with a stored backup, and verification_failed only with a rotation that leaves no doubt', async () => {
    await keepOne();
    await run();
    for (const cause of [...STORING_CAUSES, 'verification_failed' as const]) {
      clock.advance(HOUR_MS);
      await modules.attempt.recordFailure(db, { kind: 'weekly', startedAt: clock.now() }, cause);
    }
    const allOpen = await openCauses(db);
    clock.advance(HOUR_MS);
    fake.keepNextDeletion();

    const unrotated = await run();
    const afterUnrotated = {
      open: await openCauses(db),
      register: await modules.prune.storedBackups(db),
    };
    clock.advance(HOUR_MS);
    const rotated = await run();

    expect(allOpen).toStrictEqual([...STORING_CAUSES, 'verification_failed']);
    expect(unrotated).toMatchObject({ ok: true, backup: { inDoubt: true } });
    expect(afterUnrotated).toMatchObject({
      open: ['verification_failed'],
      register: {
        inDoubt: true,
        backups: [
          { objectName: 'egoscope-backup-20261116T110000Z-weekly.bin' },
          { objectName: WEEKLY_NAME },
        ],
      },
    });
    expect(rotated).toMatchObject({ ok: true, backup: { inDoubt: false } });
    expect({ open: await openCauses(db), files: await filesOf(fake) }).toMatchObject({
      open: [],
      files: [{ name: 'egoscope-backup-20261116T120000Z-weekly.bin' }],
    });
  });

  it('[CL-TRV-04] [CL-DSN-07] never closes and reopens verification_failed in one run: a stored backup whose rotation fails leaves its open incident as it was', async () => {
    const verificationIncidents = async () =>
      db
        .select({ id: incidents.id, status: incidents.status, openedAt: incidents.openedAt })
        .from(incidents)
        .where(eq(incidents.causeKey, 'verification_failed'));
    await keepOne();
    await run();
    clock.advance(HOUR_MS);
    await modules.attempt.recordFailure(
      db,
      { kind: 'weekly', startedAt: clock.now() },
      'verification_failed',
    );
    const before = await verificationIncidents();
    const journalBefore = await messagesOf(db);
    clock.advance(HOUR_MS);
    fake.keepNextDeletion();

    const outcome = await run();

    const journal = await messagesOf(db);
    expect(outcome).toMatchObject({ ok: true, backup: { inDoubt: true } });
    expect(before).toMatchObject([{ status: 'open', openedAt: new Date(AT + HOUR_MS) }]);
    expect(await verificationIncidents()).toStrictEqual(before);
    expect(journal.slice(journalBefore.length)).toStrictEqual(['backup_stored']);
  });

  it('[CL-TRV-04] emits the facts of its incidents in the pass it runs in, those of its rotation included', async () => {
    const inPass = async () =>
      modules.backup.runBackup(db, {
        kind: 'weekly',
        storage: fake,
        context: CONTEXT,
        passId: PASS_ID,
      });
    await keepOne();
    await inPass();
    clock.advance(HOUR_MS);
    fake.failNext('upload', UNAVAILABLE);
    await inPass();
    clock.advance(HOUR_MS);
    fake.keepNextDeletion();

    await inPass();

    const facts = await db
      .select({ kind: outboxFacts.kind, passId: outboxFacts.passId })
      .from(outboxFacts)
      .orderBy(asc(outboxFacts.id));
    // upload_failed opened, then closed by the stored backup; verification_failed opened by its rotation.
    expect(facts).toStrictEqual([
      { kind: 'incident_opened', passId: PASS_ID },
      { kind: 'incident_closed', passId: PASS_ID },
      { kind: 'incident_opened', passId: PASS_ID },
    ]);
    expect(await openCauses(db)).toStrictEqual(['verification_failed']);
  });

  it('[TRV-50] [CL-TRV-04] deletes at the next stored backup the half-created file of an interrupted upload that its own removal could not list', async () => {
    fake.interruptNextUpload();
    fake.failNext('list', UNAVAILABLE);

    const failed = await run();
    const left = await filesOf(fake);
    clock.advance(HOUR_MS);
    const retried = await run();

    expect(failed).toStrictEqual({ ok: false, error: { cause: 'upload_failed' } });
    expect(left).toStrictEqual([{ name: WEEKLY_NAME, sizeBytes: 0, complete: false }]);
    expect(retried).toMatchObject({ ok: true, backup: { inDoubt: false } });
    expect(await namesOf(fake)).toStrictEqual(['egoscope-backup-20261116T050000Z-weekly.bin']);
  });
});
