import { beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createFakeBackupStorage } from '@/lib/backup-storage';
import { createTestDatabase, parameterOverrides } from '@/lib/db';
import { DATABASE_TEST_TIMEOUT_MS } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import type { BackupStorage, FakeBackupStorage, StoredFile } from '@/lib/backup-storage';
import type { Database } from '@/lib/db';

// Monday 16 November 2026, 04:00:00.250 UTC.
const AT = toEpochMs(Date.UTC(2026, 10, 16, 4, 0, 0, 250));
const HOUR_MS = 3_600_000;
const KEY_TEXT = Buffer.alloc(32, 3).toString('base64');
// What the encryption adds to an archive: the mark, the nonce and the tag (operations.md §5.2).
const ENCRYPTION_BYTES = 16 + 12 + 16;
const MAX_FILE_BYTES = 50_000_000;
const CONTEXT = { deadline: toEpochMs(AT + HOUR_MS), signal: new AbortController().signal };
const UNAVAILABLE = { kind: 'unavailable' } as const;
const NO_COST = { httpRequests: 0, bytesSent: 0, bytesReceived: 0, rateLimitResetsAt: null };
const ARCHIVE = new TextEncoder().encode('PK the archive of a test');
// The size limit of a file, 1 MB, as `quotas.backupStorage.maxFileMegabytes` sets it.
const LIMIT_MEGABYTES = 1;
const LIMIT_BYTES = 1_000_000;

/** The storing step, over a configuration whose backup key is `key`, or none. */
async function load(key: string) {
  vi.resetModules();
  vi.stubEnv('BACKUP_ENCRYPTION_KEY', key);
  return import('./store');
}

/** The names of the files that `storage` lists. */
async function namesOf(storage: BackupStorage): Promise<readonly string[]> {
  const listed = await storage.list(CONTEXT);
  return listed.ok ? listed.value.map((file) => file.name) : ['the storage cannot be listed'];
}

/** `storage`, whose listing shows each file as `change` gives it. */
function listingAs(
  storage: BackupStorage,
  change: (file: StoredFile) => readonly StoredFile[],
): BackupStorage {
  return {
    ...storage,
    list: async (context) => {
      const listed = await storage.list(context);
      return listed.ok
        ? { ...listed, value: listed.value.flatMap((file) => change(file)) }
        : listed;
    },
  };
}

describe('the storing of a backup file', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let fake: FakeBackupStorage;
  let store: Awaited<ReturnType<typeof load>>;

  beforeAll(async () => {
    store = await load(KEY_TEXT);
  }, DATABASE_TEST_TIMEOUT_MS);

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(AT)));
    const database = await createTestDatabase();
    onTestFinished(database.close);
    db = database.db;
    fake = createFakeBackupStorage({ maxFileBytes: MAX_FILE_BYTES });
  }, DATABASE_TEST_TIMEOUT_MS);

  const stored = async (name: string, storage: BackupStorage, archive = ARCHIVE) =>
    store.storeBackup(db, {
      storage,
      context: CONTEXT,
      name,
      archive: async () => {
        await Promise.resolve();
        return archive;
      },
    });

  it('[TRV-50] [CL-TRV-04] counts a backup stored only once the listing shows it complete at its full size, and deletes a short or half-created one', async () => {
    const storeAs = async (name: string, change: (file: StoredFile) => readonly StoredFile[]) =>
      stored(name, listingAs(fake, change));

    const missing = await storeAs('missing.bin', () => []);
    const short = await storeAs('short.bin', (file) => [
      file.name === 'short.bin' ? { ...file, sizeBytes: file.sizeBytes - 1 } : file,
    ]);
    const half = await storeAs('half.bin', (file) => [
      file.name === 'half.bin' ? { ...file, complete: false } : file,
    ]);
    const whole = await storeAs('whole.bin', (file) => [file]);

    expect([missing, short, half]).toStrictEqual([
      { ok: false, error: 'verification_failed' },
      { ok: false, error: 'verification_failed' },
      { ok: false, error: 'verification_failed' },
    ]);
    expect(whole).toMatchObject({
      ok: true,
      value: { name: 'whole.bin', sizeBytes: ARCHIVE.byteLength + ENCRYPTION_BYTES },
    });
    expect(await namesOf(fake)).toStrictEqual(['missing.bin', 'whole.bin']);
  });

  it('[CL-TRV-28] gives the quota guard the size of the encrypted file: one byte above the size limit is deferred and fails as upload_failed, the limit itself is stored', async () => {
    await db.insert(parameterOverrides).values({
      parameterKey: 'quotas.backupStorage.maxFileMegabytes',
      value: LIMIT_MEGABYTES,
      changedAt: new Date(AT),
    });
    const atLimit = new Uint8Array(LIMIT_BYTES - ENCRYPTION_BYTES);
    const aboveLimit = new Uint8Array(LIMIT_BYTES - ENCRYPTION_BYTES + 1);

    const deferred = await stored('above.bin', fake, aboveLimit);
    const allowed = await stored('limit.bin', fake, atLimit);

    expect(deferred).toStrictEqual({ ok: false, error: 'upload_failed' });
    expect(allowed).toMatchObject({ ok: true, value: { sizeBytes: LIMIT_BYTES } });
    expect(await namesOf(fake)).toStrictEqual(['limit.bin']);
  });

  it('[TRV-51] [CL-TRV-04] reads the archive only once the key, the container and the privacy of the space are checked', async () => {
    const withoutKey = await load('');
    const cases: readonly ((storage: FakeBackupStorage) => BackupStorage)[] = [
      (storage) => {
        storage.setAccess('not_configured');
        return storage;
      },
      (storage) => {
        storage.failNext('ensureContainer', UNAVAILABLE);
        return storage;
      },
      (storage) => {
        storage.failNext('checkHealth', UNAVAILABLE);
        return storage;
      },
      (storage) => {
        storage.setPrivate(false);
        return storage;
      },
      (storage) => {
        storage.setPrivate(false);
        return {
          ...storage,
          checkHealth: async (context) => {
            await storage.checkHealth(context);
            return { ok: true, value: { private: true }, call: NO_COST };
          },
        };
      },
    ];
    let reads = 0;
    const archive = async () => {
      await Promise.resolve();
      reads += 1;
      return ARCHIVE;
    };
    const unkeyed = await withoutKey.storeBackup(db, {
      storage: fake,
      context: CONTEXT,
      name: 'unkeyed.bin',
      archive,
    });
    const outcomes: unknown[] = [[unkeyed, reads]];
    for (const prepare of cases) {
      const storage = prepare(createFakeBackupStorage({ maxFileBytes: MAX_FILE_BYTES }));
      const outcome = await store.storeBackup(db, {
        storage,
        context: CONTEXT,
        name: 'a.bin',
        archive,
      });
      outcomes.push([outcome, reads]);
    }

    expect(outcomes).toStrictEqual([
      [{ ok: false, error: 'missing_key' }, 0],
      [{ ok: false, error: 'missing_token' }, 0],
      [{ ok: false, error: 'storage_unreachable' }, 0],
      [{ ok: false, error: 'storage_unreachable' }, 0],
      [{ ok: false, error: 'storage_not_private' }, 0],
      [{ ok: false, error: 'storage_not_private' }, 1],
    ]);
  });
});
