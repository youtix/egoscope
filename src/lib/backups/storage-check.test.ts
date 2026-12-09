import { beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createFakeBackupStorage } from '@/lib/backup-storage';
import { backups, createTestDatabase, incidents, journalEntries, quotaUsage } from '@/lib/db';
import { parseServerEnv } from '@/lib/env';
import { DATABASE_TEST_TIMEOUT_MS } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { decrypt, encrypt } from './encryption';

import type { BackupStorage, FakeBackupStorage } from '@/lib/backup-storage';
import type { Database } from '@/lib/db';
import type { Secret } from '@/lib/env';

// Monday 16 November 2026, 04:00:00.250 UTC.
const AT = toEpochMs(Date.UTC(2026, 10, 16, 4, 0, 0, 250));
const HOUR_MS = 3_600_000;
const KEY_TEXT = Buffer.alloc(32, 5).toString('base64');
const MAX_FILE_BYTES = 1_000_000;
const CONTEXT = { deadline: toEpochMs(AT + HOUR_MS), signal: new AbortController().signal };
const UNAVAILABLE = { kind: 'unavailable' } as const;
const PROBE = 'egoscope-check-20261116T040000Z.bin';
const PROBE_TEXT = 'Egoscope storage check 20261116T040000Z';
// Another text of the same length, which the test object never holds.
const OTHER_TEXT = new TextEncoder().encode('Egoscope storage check 20261116T050000Z');
const NO_COST = { httpRequests: 0, bytesSent: 0, bytesReceived: 0, rateLimitResetsAt: null };
// A byte of the ciphertext: after the mark of 16 bytes and the nonce of 12.
const CIPHERTEXT_BYTE = 30;
const LAST_BYTE_VALUE = 255;

/** The backup key that the configuration gives for the test's key text. */
function testKey(): Secret {
  const env = parseServerEnv({ BACKUP_ENCRYPTION_KEY: KEY_TEXT });
  if (!env.ok || env.env.BACKUP_ENCRYPTION_KEY === undefined) {
    throw new Error('The test key is not a valid backup key.');
  }
  return env.env.BACKUP_ENCRYPTION_KEY;
}

/** The storage check, over a configuration whose backup key is `key`, or none. */
async function load(key: string) {
  vi.resetModules();
  vi.stubEnv('BACKUP_ENCRYPTION_KEY', key);
  return import('./storage-check');
}

/** A copy of `bytes` whose byte at `index` differs. */
function changedAt(bytes: Uint8Array, index: number): Uint8Array {
  const copy = new Uint8Array(bytes);
  copy[index] = LAST_BYTE_VALUE - (copy[index] ?? 0);
  return copy;
}

/** Runs `script` on the fake, which then serves the check as it is. */
function scripted(script: (fake: FakeBackupStorage) => void) {
  return (fake: FakeBackupStorage): BackupStorage => {
    script(fake);
    return fake;
  };
}

/** The names of the files that `storage` holds, read with the access granted. */
async function leftIn(storage: FakeBackupStorage): Promise<readonly string[]> {
  storage.setAccess('granted');
  await storage.ensureContainer(CONTEXT);
  const listed = await storage.list(CONTEXT);
  return listed.ok ? listed.value.map((file) => file.name) : ['the storage cannot be listed'];
}

/** `storage`, which writes in `calls` each call it receives, and in `sent` the bytes of each upload. */
function recorded(storage: BackupStorage, calls: string[], sent: Uint8Array[]): BackupStorage {
  return {
    checkHealth: async (context) => {
      calls.push('checkHealth');
      return storage.checkHealth(context);
    },
    ensureContainer: async (context) => {
      calls.push('ensureContainer');
      return storage.ensureContainer(context);
    },
    upload: async (name, bytes, context) => {
      calls.push(`upload ${name}`);
      sent.push(bytes);
      return storage.upload(name, bytes, context);
    },
    list: async (context) => {
      calls.push('list');
      return storage.list(context);
    },
    delete: async (id, context) => {
      calls.push(`delete ${id}`);
      return storage.delete(id, context);
    },
    download: async (id, context) => {
      calls.push(`download ${id}`);
      return storage.download(id, context);
    },
  };
}

/** `storage`, whose reads give the stream that `change` makes of each file found. */
function readingAs(
  storage: BackupStorage,
  change: (bytes: Uint8Array) => ReadableStream<Uint8Array>,
): BackupStorage {
  return {
    ...storage,
    download: async (id, context) => {
      const read = await storage.download(id, context);
      if (!read.ok) {
        return read;
      }
      const bytes = new Uint8Array(await new Response(read.value).arrayBuffer());
      return { ...read, value: change(bytes) };
    },
  };
}

/** A stream of `chunks`, which calls `onCancel` when its reader cancels it. */
function streamOf(
  chunks: readonly Uint8Array[],
  onCancel?: () => void,
): ReadableStream<Uint8Array> {
  let next = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      const chunk = chunks[next];
      next += 1;
      if (chunk === undefined) {
        controller.close();
        return;
      }
      controller.enqueue(chunk);
    },
    cancel() {
      onCancel?.();
    },
  });
}

/** A stream that gives `chunk`, then breaks, as one does when its connection drops. */
function breakingAfter(chunk: Uint8Array): ReadableStream<Uint8Array> {
  let wasSent = false;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (wasSent) {
        controller.error(new TypeError('terminated'));
        return;
      }
      wasSent = true;
      controller.enqueue(chunk);
    },
  });
}

describe('the round trip of the storage check', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let check: Awaited<ReturnType<typeof load>>;

  beforeAll(async () => {
    check = await load(KEY_TEXT);
  }, DATABASE_TEST_TIMEOUT_MS);

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(AT)));
    const database = await createTestDatabase();
    onTestFinished(database.close);
    db = database.db;
  }, DATABASE_TEST_TIMEOUT_MS);

  const checked = async (storage: BackupStorage) =>
    check.checkStorage(db, { storage, context: CONTEXT });

  it('[TRV-47] [CL-TRV-04] writes an encrypted test object, reads and decrypts it, deletes it and finds it gone, leaving nothing behind', async () => {
    const fake = createFakeBackupStorage({ maxFileBytes: MAX_FILE_BYTES });
    const calls: string[] = [];
    const sent: Uint8Array[] = [];

    const result = await checked(recorded(fake, calls, sent));

    expect({ result, calls }).toStrictEqual({
      result: { ok: true },
      calls: [
        'ensureContainer',
        'checkHealth',
        `upload ${PROBE}`,
        'download 1',
        'delete 1',
        'list',
        'download 1',
      ],
    });
    expect(sent.map((bytes) => decrypt(bytes, testKey()))).toStrictEqual([
      { ok: true, value: new TextEncoder().encode(PROBE_TEXT) },
    ]);
    expect(await leftIn(fake)).toStrictEqual([]);
    expect(
      await db.select({ used: quotaUsage.used, limitKey: quotaUsage.limitKey }).from(quotaUsage),
    ).toContainEqual({ used: 8, limitKey: 'quotas.backupStorage.requestsPerHour' });
    expect({
      backups: await db.select().from(backups),
      journal: await db.select().from(journalEntries),
      incidents: await db.select().from(incidents),
    }).toStrictEqual({ backups: [], journal: [], incidents: [] });
  });

  it('[TRV-47] [CL-TRV-04] fails at the step of the key with the cause missing_key, without any storage call', async () => {
    const withoutKey = await load('');
    const calls: string[] = [];

    const result = await withoutKey.checkStorage(db, {
      storage: recorded(createFakeBackupStorage({ maxFileBytes: MAX_FILE_BYTES }), calls, []),
      context: CONTEXT,
    });

    expect({ result, calls }).toStrictEqual({
      result: { ok: false, step: 'key', cause: 'missing_key' },
      calls: [],
    });
  });

  it('[TRV-47] [CL-TRV-04] gives the first step that fails with its cause, deletes what it wrote unless the deletion is the failure, and records nothing', async () => {
    const cases: readonly ((fake: FakeBackupStorage) => Promise<BackupStorage> | BackupStorage)[] =
      [
        scripted((fake) => fake.setAccess('not_configured')),
        scripted((fake) => fake.setAccess('token_expired')),
        scripted((fake) => fake.failNext('ensureContainer', UNAVAILABLE)),
        scripted((fake) => fake.failNext('checkHealth', UNAVAILABLE)),
        scripted((fake) => fake.setPrivate(false)),
        scripted((fake) => fake.failNext('upload', UNAVAILABLE)),
        scripted((fake) => fake.interruptNextUpload()),
        async (fake) => {
          await fake.ensureContainer(CONTEXT);
          await fake.upload(PROBE, new Uint8Array([1]), CONTEXT);
          return fake;
        },
        (fake) => {
          fake.setPrivate(false);
          return {
            ...fake,
            checkHealth: async (context) => {
              await fake.checkHealth(context);
              return { ok: true, value: { private: true }, call: NO_COST };
            },
          };
        },
        scripted((fake) => fake.failNext('download', UNAVAILABLE)),
        (fake) => readingAs(fake, (bytes) => streamOf([bytes, new Uint8Array([0])])),
        (fake) => readingAs(fake, (bytes) => streamOf([changedAt(bytes, CIPHERTEXT_BYTE)])),
        (fake) => readingAs(fake, (bytes) => breakingAfter(bytes.subarray(0, 1))),
        (fake) => readingAs(fake, () => streamOf([encrypt(OTHER_TEXT, testKey())])),
        scripted((fake) => fake.failNext('delete', UNAVAILABLE)),
        scripted((fake) => fake.keepNextDeletion()),
        scripted((fake) => fake.failNext('list', UNAVAILABLE)),
      ];

    const outcomes: unknown[] = [];
    for (const prepare of cases) {
      const fake = createFakeBackupStorage({ maxFileBytes: MAX_FILE_BYTES });
      const result = await checked(await prepare(fake));
      outcomes.push([result, await leftIn(fake)]);
    }

    expect(outcomes).toStrictEqual([
      [{ ok: false, step: 'container', cause: 'missing_token' }, []],
      [{ ok: false, step: 'container', cause: 'missing_token' }, []],
      [{ ok: false, step: 'container', cause: 'storage_unreachable' }, []],
      [{ ok: false, step: 'privacy', cause: 'storage_unreachable' }, []],
      [{ ok: false, step: 'privacy', cause: 'storage_not_private' }, []],
      [{ ok: false, step: 'write', cause: 'upload_failed' }, []],
      [{ ok: false, step: 'write', cause: 'upload_failed' }, []],
      [{ ok: false, step: 'write', cause: 'upload_failed' }, [PROBE]],
      [{ ok: false, step: 'write', cause: 'storage_not_private' }, []],
      [{ ok: false, step: 'read', cause: 'storage_unreachable' }, []],
      [{ ok: false, step: 'read', cause: 'verification_failed' }, []],
      [{ ok: false, step: 'decrypt', cause: 'verification_failed' }, []],
      [{ ok: false, step: 'read', cause: 'storage_unreachable' }, []],
      [{ ok: false, step: 'decrypt', cause: 'verification_failed' }, []],
      [{ ok: false, step: 'delete', cause: 'storage_unreachable' }, [PROBE]],
      [{ ok: false, step: 'gone', cause: 'verification_failed' }, [PROBE]],
      [{ ok: false, step: 'gone', cause: 'storage_unreachable' }, []],
    ]);
    expect({
      backups: await db.select().from(backups),
      journal: await db.select().from(journalEntries),
    }).toStrictEqual({ backups: [], journal: [] });
  });

  it('[CL-TRV-04] stops reading the test object one byte past the bytes it wrote, and cancels the stream', async () => {
    const fake = createFakeBackupStorage({ maxFileBytes: MAX_FILE_BYTES });
    let wasCancelled = false;
    const longer = readingAs(fake, (bytes) =>
      streamOf(
        [bytes.subarray(0, 1), bytes.subarray(1), new Uint8Array([0]), new Uint8Array([0])],
        () => {
          wasCancelled = true;
        },
      ),
    );
    const exact = readingAs(fake, (bytes) => streamOf([bytes.subarray(0, 1), bytes.subarray(1)]));

    const tooLong = await checked(longer);
    const whole = await checked(exact);

    expect({ tooLong, wasCancelled, whole }).toStrictEqual({
      tooLong: { ok: false, step: 'read', cause: 'verification_failed' },
      wasCancelled: true,
      whole: { ok: true },
    });
  });
});
