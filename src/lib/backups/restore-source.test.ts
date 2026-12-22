import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import { createFakeBackupStorage } from '@/lib/backup-storage';
import { createTestDatabase, journalEntries, quotaUsage } from '@/lib/db';
import { parseServerEnv } from '@/lib/env';
import { DATABASE_TEST_TIMEOUT_MS } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { encrypt } from './encryption';
import { archiveOf, downloadBackup } from './restore-source';

import type { BackupStorage, FakeBackupStorage } from '@/lib/backup-storage';
import type { Database } from '@/lib/db';
import type { Secret } from '@/lib/env';

// Monday 16 November 2026, 04:00 UTC, and the bounds of the calls.
const AT = toEpochMs(Date.UTC(2026, 10, 16, 4));
const HOUR_MS = 3_600_000;
const CONTEXT = { deadline: toEpochMs(AT + HOUR_MS), signal: new AbortController().signal };
const MAX_FILE_BYTES = 1_000_000;
// Two backup keys of 32 bytes in base64, as the deployment configuration holds them.
const KEY_TEXT = Buffer.alloc(32, 7).toString('base64');
const OTHER_KEY_TEXT = Buffer.alloc(32, 9).toString('base64');
// An archive starts as every ZIP archive does; the rest stands for its entries.
const ARCHIVE = Buffer.concat([Buffer.from('PK\u{3}\u{4}', 'latin1'), Buffer.from('entries')]);
const NAME = 'egoscope-backup-20261115T040000Z-weekly.bin';
const UNAVAILABLE = { kind: 'unavailable' } as const;
const REQUESTS_PER_HOUR = 'quotas.backupStorage.requestsPerHour';

/** The backup key that the configuration gives for `text`. */
function keyOf(text: string): Secret {
  const env = parseServerEnv({ BACKUP_ENCRYPTION_KEY: text });
  if (!env.ok || env.env.BACKUP_ENCRYPTION_KEY === undefined) {
    throw new Error('The test key is not a valid backup key.');
  }
  return env.env.BACKUP_ENCRYPTION_KEY;
}

describe('archiveOf', () => {
  it('[TRV-53] takes a full export as it is, with or without a key', () => {
    expect([archiveOf(ARCHIVE, null), archiveOf(ARCHIVE, keyOf(KEY_TEXT))]).toStrictEqual([
      { ok: true, value: ARCHIVE },
      { ok: true, value: ARCHIVE },
    ]);
  });

  it('[TRV-53] [CL-TRV-04] decrypts a backup under the key it was made with', () => {
    const file = encrypt(ARCHIVE, keyOf(KEY_TEXT));

    expect(archiveOf(file, keyOf(KEY_TEXT))).toStrictEqual({
      ok: true,
      value: new Uint8Array(ARCHIVE),
    });
  });

  it.each([
    [
      'a backup without a key',
      () => archiveOf(encrypt(ARCHIVE, keyOf(KEY_TEXT)), null),
      'missing_key',
    ],
    [
      'a backup under another key',
      () => archiveOf(encrypt(ARCHIVE, keyOf(KEY_TEXT)), keyOf(OTHER_KEY_TEXT)),
      'not_authentic',
    ],
    [
      'a file that is neither',
      () => archiveOf(Buffer.from('PK an archive cut at its mark'), keyOf(KEY_TEXT)),
      'not_an_archive',
    ],
  ])('[TRV-53] [CL-TRV-04] refuses %s', (_what, open, kind) => {
    expect(open()).toStrictEqual({ ok: false, error: { kind } });
  });
});

describe('downloadBackup', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let storage: FakeBackupStorage;

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(AT)));
    const database = await createTestDatabase();
    onTestFinished(database.close);
    db = database.db;
    storage = createFakeBackupStorage({ maxFileBytes: MAX_FILE_BYTES });
    await storage.ensureContainer(CONTEXT);
  }, DATABASE_TEST_TIMEOUT_MS);

  const download = async (from: BackupStorage) =>
    downloadBackup(db, { storage: from, context: CONTEXT }, NAME);

  it('[TRV-53] downloads the complete backup of that name whole, through the stream of the storage', async () => {
    await storage.upload(
      'egoscope-backup-20261108T040000Z-weekly.bin',
      ARCHIVE.subarray(1),
      CONTEXT,
    );
    await storage.upload(NAME, ARCHIVE, CONTEXT);

    await expect(download(storage)).resolves.toStrictEqual({
      ok: true,
      value: Buffer.from(ARCHIVE),
    });
  });

  it('[TRV-53] [TRV-50] finds no backup in a name that the storage holds only half-created', async () => {
    storage.interruptNextUpload();
    await storage.upload(NAME, ARCHIVE, CONTEXT);

    await expect(download(storage)).resolves.toStrictEqual({
      ok: false,
      error: { kind: 'backup_not_found', name: NAME },
    });
  });

  it.each([['list' as const], ['download' as const]])(
    '[TRV-53] [TRV-41] [TRV-42] refuses when the storage fails to %s, and journals no failed call, since the command answers at once',
    async (operation) => {
      await storage.upload(NAME, ARCHIVE, CONTEXT);
      storage.failNext(operation, UNAVAILABLE);

      await expect(download(storage)).resolves.toStrictEqual({
        ok: false,
        error: { kind: 'storage_failed', error: UNAVAILABLE },
      });
      expect(
        await db.select({ messageKey: journalEntries.messageKey }).from(journalEntries),
      ).toStrictEqual([]);
    },
  );

  it('[TRV-04] [CL-TRV-28] counts the listing and the download in the quota guard, and a call that the guard holds back is never made', async () => {
    await storage.upload(NAME, ARCHIVE, CONTEXT);
    await download(storage);
    const counted = await db
      .select({ used: quotaUsage.used })
      .from(quotaUsage)
      .where(eq(quotaUsage.limitKey, REQUESTS_PER_HOUR));
    storage.failNext('download', { kind: 'rate_limited' }, toEpochMs(AT + HOUR_MS));

    const limited = await download(storage);
    const held = await download(storage);

    expect(counted).toStrictEqual([{ used: 2 }]);
    expect([limited, held]).toStrictEqual([
      { ok: false, error: { kind: 'storage_failed', error: { kind: 'rate_limited' } } },
      {
        ok: false,
        error: {
          kind: 'storage_failed',
          error: { kind: 'deferred', availableAt: toEpochMs(AT + HOUR_MS) },
        },
      },
    ]);
  });

  it('[TRV-53] refuses a download that breaks off', async () => {
    await storage.upload(NAME, ARCHIVE, CONTEXT);
    const broken: BackupStorage = {
      ...storage,
      download: async (id, context) => {
        const answer = await storage.download(id, context);
        const value = new ReadableStream<Uint8Array>({
          pull(controller) {
            controller.error(new Error('The connection was reset.'));
          },
        });
        return answer.ok ? { ...answer, value } : answer;
      },
    };

    await expect(download(broken)).resolves.toStrictEqual({
      ok: false,
      error: { kind: 'storage_failed', error: null },
    });
  });
});
