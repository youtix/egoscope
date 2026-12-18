import { and, asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import { createFakeBackupStorage } from '@/lib/backup-storage';
import { backups, createTestDatabase, incidents, outboxFacts, parameterOverrides } from '@/lib/db';
import { open } from '@/lib/incidents';
import { DATABASE_TEST_TIMEOUT_MS } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { backupName, fingerprintHorizon, lastBackup, pruneBackups, storedBackups } from './prune';

import type { BackupKind } from './archive';
import type { BackupStorage, FakeBackupStorage } from '@/lib/backup-storage';
import type { Database } from '@/lib/db';
import type { OverridableKey } from '@/lib/params';
import type { EpochMs, FixedClock } from '@/lib/time';

// Monday 16 November 2026, 04:00 UTC.
const AT = toEpochMs(Date.UTC(2026, 10, 16, 4));
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const YEAR_MS = 365 * DAY_MS;
const MAX_FILE_BYTES = 1_000_000;
const CONTEXT = { deadline: toEpochMs(AT + YEAR_MS), signal: new AbortController().signal };
const UNAVAILABLE = { kind: 'unavailable' } as const;
const NO_COST = { httpRequests: 0, bytesSent: 0, bytesReceived: 0, rateLimitResetsAt: null };
const VERIFICATION_FAILED = { kind: 'backup_failed', cause: 'verification_failed' } as const;
const BYTES = new Uint8Array([1, 2, 3]);
const PASS_ID = '4b1e7c2a-9d3f-4a68-8c05-6e2f1d9b7a43';

/** The instant `days` days before the test's instant. */
const daysBefore = (days: number): EpochMs => toEpochMs(AT - days * DAY_MS);

/** `storage`, whose `call`-th listing fails as an unavailable service. */
function failingListing(storage: BackupStorage, call: number): BackupStorage {
  let calls = 0;
  return {
    ...storage,
    list: async (context) => {
      calls += 1;
      return calls === call
        ? { ok: false, error: UNAVAILABLE, call: NO_COST }
        : storage.list(context);
    },
  };
}

/** `storage`, whose listings after the first leave out the file named `name`. */
function hidingAfterFirst(storage: BackupStorage, name: string): BackupStorage {
  let calls = 0;
  return {
    ...storage,
    list: async (context) => {
      calls += 1;
      const listed = await storage.list(context);
      return calls > 1 && listed.ok
        ? { ...listed, value: listed.value.filter((file) => file.name !== name) }
        : listed;
    },
  };
}

describe('the rotation and the backup register', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let clock: FixedClock;
  let fake: FakeBackupStorage;

  beforeEach(async () => {
    clock = fixedClock(AT);
    onTestFinished(installFakeClock(clock));
    const database = await createTestDatabase();
    onTestFinished(database.close);
    db = database.db;
    fake = createFakeBackupStorage({ maxFileBytes: MAX_FILE_BYTES });
    await fake.ensureContainer(CONTEXT);
  }, DATABASE_TEST_TIMEOUT_MS);

  const rotate = async (storage: BackupStorage = fake) =>
    pruneBackups(db, { storage, context: CONTEXT, passId: PASS_ID });
  const upload = async (kind: BackupKind, at: EpochMs) => {
    await fake.upload(backupName(kind, at), BYTES, CONTEXT);
  };
  const override = async (key: OverridableKey, value: unknown) => {
    await db
      .insert(parameterOverrides)
      .values({ parameterKey: key, value, changedAt: new Date(AT) })
      .onConflictDoUpdate({ target: parameterOverrides.parameterKey, set: { value } });
  };
  const insertDone = async (at: EpochMs, extra: Partial<typeof backups.$inferInsert> = {}) => {
    const [row] = await db
      .insert(backups)
      .values({
        kind: 'weekly',
        status: 'done',
        startedAt: new Date(at),
        finishedAt: new Date(at),
        objectName: backupName('weekly', at),
        sizeBytes: BYTES.byteLength,
        ...extra,
      })
      .returning({ id: backups.id });
    return row?.id;
  };
  const insertFailed = async (
    at: EpochMs,
    cause: 'storage_unreachable' | 'upload_failed' | 'verification_failed',
    { kind = 'weekly', endedAt = at }: { kind?: BackupKind; endedAt?: EpochMs } = {},
  ) => {
    await db.insert(backups).values({
      kind,
      status: 'failed',
      startedAt: new Date(at),
      finishedAt: new Date(endedAt),
      failureCause: cause,
    });
  };
  const fileNames = async () => {
    const listed = await fake.list(CONTEXT);
    return listed.ok ? listed.value.map((file) => file.name) : [];
  };
  const register = async () =>
    db
      .select({
        objectName: backups.objectName,
        deletedAt: backups.deletedAt,
        deletionFailedAt: backups.deletionFailedAt,
      })
      .from(backups)
      .orderBy(asc(backups.startedAt));
  const deletions = async () => {
    const rows = await register();
    return rows.map((row) => row.deletedAt);
  };
  const doubts = async () => {
    const rows = await register();
    return rows.map((row) => row.deletionFailedAt);
  };
  const isOpen = async () => {
    const rows = await db
      .select({ id: incidents.id })
      .from(incidents)
      .where(
        and(
          eq(incidents.kind, 'backup_failed'),
          eq(incidents.causeKey, 'verification_failed'),
          eq(incidents.status, 'open'),
        ),
      );
    return rows.length === 1;
  };

  it('[TRV-50] [CL-TRV-04] aligns the register with the listing: a row read from the name of a listed backup it lacks, deleted_at on a stored row whose file is gone', async () => {
    await upload('weekly', toEpochMs(AT - 2 * YEAR_MS));
    await upload('before_update', toEpochMs(AT - HOUR_MS));
    fake.interruptNextUpload();
    await upload('manual', toEpochMs(AT - 2 * HOUR_MS));
    for (const name of [
      'egoscope-check-20261116T040000Z.bin',
      'egoscope-backup-20261116T040000Z-daily.bin',
      'egoscope-backup-20261332T040000Z-weekly.bin',
    ]) {
      await fake.upload(name, BYTES, CONTEXT);
    }
    await insertDone(daysBefore(15));
    await insertFailed(daysBefore(14), 'upload_failed');

    const rotation = await rotate();

    expect(rotation).toStrictEqual({ aligned: 3, deleted: 0, inDoubt: false });
    expect(await fileNames()).toHaveLength(6);
    expect(await register()).toStrictEqual([
      {
        objectName: 'egoscope-backup-20241116T040000Z-weekly.bin',
        deletedAt: null,
        deletionFailedAt: null,
      },
      {
        objectName: backupName('weekly', daysBefore(15)),
        deletedAt: new Date(AT),
        deletionFailedAt: null,
      },
      { objectName: null, deletedAt: null, deletionFailedAt: null },
      {
        objectName: 'egoscope-backup-20261116T030000Z-before_update.bin',
        deletedAt: null,
        deletionFailedAt: null,
      },
    ]);
    expect(await storedBackups(db)).toMatchObject({
      inDoubt: false,
      backups: [
        { kind: 'before_update', startedAt: AT - HOUR_MS, sizeBytes: 3 },
        { kind: 'weekly', startedAt: AT - 2 * YEAR_MS, sizeBytes: 3 },
      ],
    });
    expect(await lastBackup(db)).toStrictEqual({
      kind: 'before_update',
      status: 'done',
      startedAt: AT - HOUR_MS,
      finishedAt: null,
      sizeBytes: 3,
      failureCause: null,
    });
  });

  it('[TRV-50] [CL-TRV-04] keeps the newest backups.kept listed backups, all kinds counted together, and deletes the others, each deletion confirmed', async () => {
    await override('backups.kept', 2);
    await upload('weekly', daysBefore(3));
    await upload('weekly', AT);
    await upload('before_update', daysBefore(2));
    await upload('manual', daysBefore(1));

    const rotation = await rotate();

    expect(rotation).toStrictEqual({ aligned: 4, deleted: 2, inDoubt: false });
    expect(await fileNames()).toStrictEqual([
      backupName('weekly', AT),
      backupName('manual', daysBefore(1)),
    ]);
    expect(await deletions()).toStrictEqual([new Date(AT), new Date(AT), null, null]);
    expect(await isOpen()).toBe(false);
  });

  it('[CL-TRV-04] [CL-DSN-07] keeps a backup whose deletion is not verified in the register as stored and in doubt, opens backup_failed, and deletes it at the next rotation', async () => {
    await override('backups.kept', 1);
    await upload('weekly', daysBefore(7));
    await upload('weekly', AT);
    fake.keepNextDeletion();

    const unverified = await rotate();
    const stored = await storedBackups(db);
    const afterUnverified = {
      register: await register(),
      stored: stored.backups.length,
      open: await isOpen(),
    };
    clock.advance(HOUR_MS);
    const deleted = await rotate();

    expect([unverified, deleted]).toStrictEqual([
      { aligned: 2, deleted: 0, inDoubt: true },
      { aligned: 0, deleted: 1, inDoubt: false },
    ]);
    expect(afterUnverified).toStrictEqual({
      register: [
        {
          objectName: backupName('weekly', daysBefore(7)),
          deletedAt: null,
          deletionFailedAt: new Date(AT),
        },
        { objectName: backupName('weekly', AT), deletedAt: null, deletionFailedAt: null },
      ],
      stored: 2,
      open: true,
    });
    expect(await deletions()).toStrictEqual([new Date(AT + HOUR_MS), null]);
    expect({ files: await fileNames(), open: await isOpen() }).toStrictEqual({
      files: [backupName('weekly', AT)],
      open: false,
    });
    expect(
      await db
        .select({ kind: outboxFacts.kind, passId: outboxFacts.passId })
        .from(outboxFacts)
        .orderBy(asc(outboxFacts.id)),
    ).toStrictEqual([
      { kind: 'incident_opened', passId: PASS_ID },
      { kind: 'incident_closed', passId: PASS_ID },
    ]);
  });

  it('[CL-TRV-04] confirms a deletion only when its address answers that the file is gone and the new listing succeeds; a file the listing no longer holds is gone', async () => {
    await override('backups.kept', 1);
    await upload('weekly', daysBefore(7));
    await upload('weekly', AT);
    fake.failNext('download', UNAVAILABLE);

    const unreachable = await rotate();
    clock.advance(HOUR_MS);
    const aligned = await rotate();
    await upload('manual', toEpochMs(AT + HOUR_MS));
    clock.advance(HOUR_MS);
    const unlisted = await rotate(failingListing(fake, 2));

    expect([unreachable, aligned, unlisted]).toStrictEqual([
      { aligned: 2, deleted: 0, inDoubt: true },
      { aligned: 1, deleted: 0, inDoubt: false },
      { aligned: 1, deleted: 0, inDoubt: true },
    ]);
    expect(await register()).toStrictEqual([
      {
        objectName: backupName('weekly', daysBefore(7)),
        deletedAt: new Date(AT + HOUR_MS),
        deletionFailedAt: new Date(AT),
      },
      {
        objectName: backupName('weekly', AT),
        deletedAt: null,
        deletionFailedAt: new Date(AT + 2 * HOUR_MS),
      },
      {
        objectName: backupName('manual', toEpochMs(AT + HOUR_MS)),
        deletedAt: null,
        deletionFailedAt: null,
      },
    ]);
    expect(await isOpen()).toBe(true);
  });

  it('[CL-TRV-04] leaves a deletion unverified while the address of the file still returns it, though the new listing no longer shows it', async () => {
    await override('backups.kept', 1);
    await upload('weekly', daysBefore(7));
    await upload('weekly', AT);
    fake.keepNextDeletion();
    const hidden = hidingAfterFirst(fake, backupName('weekly', daysBefore(7)));

    const rotation = await rotate(hidden);

    expect(rotation).toStrictEqual({ aligned: 2, deleted: 0, inDoubt: true });
    expect(await doubts()).toStrictEqual([new Date(AT), null]);
    expect(await fileNames()).toHaveLength(2);
    expect(await isOpen()).toBe(true);
  });

  it('[CL-TRV-04] leaves a deletion unverified while the new listing still shows the file, though its address answers that it is not there', async () => {
    await override('backups.kept', 1);
    await upload('weekly', daysBefore(7));
    await upload('weekly', AT);
    fake.keepNextDeletion();
    const unaddressed: BackupStorage = {
      ...fake,
      download: async (id, context) => {
        await fake.download(id, context);
        return { ok: false, error: { kind: 'not_found' }, call: NO_COST };
      },
    };

    const rotation = await rotate(unaddressed);

    expect(rotation).toStrictEqual({ aligned: 2, deleted: 0, inDoubt: true });
    expect(await doubts()).toStrictEqual([new Date(AT), null]);
  });

  it('[CL-TRV-04] leaves a deletion unverified, without failing, when the address of the file answers with a stream that breaks', async () => {
    await override('backups.kept', 1);
    await upload('weekly', daysBefore(7));
    await upload('weekly', AT);
    fake.keepNextDeletion();
    const broken = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.error(new TypeError('terminated'));
      },
    });
    const breaking: BackupStorage = {
      ...hidingAfterFirst(fake, backupName('weekly', daysBefore(7))),
      download: async (id, context) => {
        await fake.download(id, context);
        return { ok: true, value: broken, call: NO_COST };
      },
    };

    const rotation = await rotate(breaking);

    expect(rotation).toStrictEqual({ aligned: 2, deleted: 0, inDoubt: true });
    expect(await doubts()).toStrictEqual([new Date(AT), null]);
  });

  it('[TRV-50] [CL-TRV-04] deletes the half-created file of a failed attempt, named by its kind and its start, and leaves alone one whose attempt has not ended, nor counts either as a backup', async () => {
    const failedAt = toEpochMs(daysBefore(1) + 250);
    fake.interruptNextUpload();
    await upload('manual', failedAt);
    fake.interruptNextUpload();
    await upload('weekly', AT);
    await upload('weekly', daysBefore(2));
    // The upload took two seconds: the attempt ended in a later second than its file's name.
    await insertFailed(failedAt, 'upload_failed', {
      kind: 'manual',
      endedAt: toEpochMs(failedAt + 2000),
    });
    // A failed attempt of another kind at the same second wrote no file of that name.
    await insertFailed(AT, 'upload_failed', { kind: 'manual' });

    const rotation = await rotate();

    expect(rotation).toStrictEqual({ aligned: 1, deleted: 0, inDoubt: false });
    expect(await fileNames()).toStrictEqual([
      backupName('weekly', AT),
      backupName('weekly', daysBefore(2)),
    ]);
  });

  it('[TRV-50] [CL-TRV-04] keeps and counts a complete file that a failed attempt names, unless that attempt uploaded it and failed its verification and no stored backup holds its name', async () => {
    // The verification listing failed after a stored upload: the file is complete.
    const unlisted = daysBefore(3);
    // A stored backup holds this name, which a failed attempt of the same second and kind names too.
    const taken = daysBefore(2);
    // The listing showed the attempt's own upload short, and its removal could not list.
    const unverified = daysBefore(1);
    await upload('weekly', unlisted);
    await upload('manual', taken);
    await upload('weekly', unverified);
    await insertFailed(unlisted, 'storage_unreachable');
    await insertDone(taken, { kind: 'manual', objectName: backupName('manual', taken) });
    await insertFailed(taken, 'verification_failed', { kind: 'manual' });
    await insertFailed(unverified, 'verification_failed');

    const rotation = await rotate();

    expect(rotation).toStrictEqual({ aligned: 1, deleted: 0, inDoubt: false });
    expect(await fileNames()).toStrictEqual([
      backupName('weekly', unlisted),
      backupName('manual', taken),
    ]);
    expect(await storedBackups(db)).toMatchObject({
      inDoubt: false,
      backups: [
        { kind: 'manual', startedAt: taken },
        { kind: 'weekly', startedAt: unlisted },
      ],
    });
  });

  it('[CL-TRV-04] [CL-DSN-07] marks in doubt the stored backups beyond the count when it cannot list, and opens backup_failed', async () => {
    await override('backups.kept', 2);
    await insertDone(daysBefore(5), { deletedAt: new Date(daysBefore(4)) });
    await insertFailed(daysBefore(3), 'upload_failed');
    await insertDone(AT);
    await insertDone(daysBefore(2));
    await insertDone(daysBefore(1));
    fake.failNext('list', UNAVAILABLE);

    const rotation = await rotate();

    expect(rotation).toStrictEqual({ aligned: 0, deleted: 0, inDoubt: true });
    expect(await doubts()).toStrictEqual([null, null, new Date(AT), null, null]);
    expect(await isOpen()).toBe(true);
    expect(
      await db.select({ kind: outboxFacts.kind, passId: outboxFacts.passId }).from(outboxFacts),
    ).toStrictEqual([{ kind: 'incident_opened', passId: PASS_ID }]);
  });

  it('[CL-DSN-07] lifts the doubt on a backup that a raised backups.kept keeps within the count, and closes backup_failed', async () => {
    await override('backups.kept', 1);
    await upload('weekly', daysBefore(7));
    await upload('weekly', AT);
    fake.keepNextDeletion();
    await rotate();
    await override('backups.kept', 2);
    clock.advance(HOUR_MS);

    const rotation = await rotate();

    expect(rotation).toStrictEqual({ aligned: 0, deleted: 0, inDoubt: false });
    expect(await doubts()).toStrictEqual([null, null]);
    expect(await fileNames()).toHaveLength(2);
    expect(await isOpen()).toBe(false);
  });

  it('[CL-TRV-04] keeps verification_failed open while the latest attempt is a stored file that the listing did not show complete, and closes it otherwise', async () => {
    await upload('weekly', daysBefore(7));
    await insertFailed(AT, 'verification_failed');
    await db.transaction(async (tx) => open(tx, VERIFICATION_FAILED));

    const afterUnverified = await rotate();
    const wasOpen = await isOpen();
    await insertFailed(toEpochMs(AT + HOUR_MS), 'upload_failed');
    const afterOtherFailure = await rotate();

    expect([afterUnverified, afterOtherFailure]).toStrictEqual([
      { aligned: 1, deleted: 0, inDoubt: false },
      { aligned: 0, deleted: 0, inDoubt: false },
    ]);
    expect(wasOpen).toBe(true);
    expect(await isOpen()).toBe(false);
  });

  it('[CL-DSN-07] gives the register: the stored backups newest first, one in doubt included, the failed and the deleted left out', async () => {
    const oldest = await insertDone(daysBefore(2));
    const manual = await insertDone(AT, {
      kind: 'manual',
      objectName: backupName('manual', AT),
      sizeBytes: null,
    });
    const doubtful = await insertDone(daysBefore(1), { deletionFailedAt: new Date(AT) });
    await insertDone(daysBefore(3), { deletedAt: new Date(AT), deletionFailedAt: new Date(AT) });
    await insertFailed(toEpochMs(AT + HOUR_MS), 'upload_failed');

    const before = await storedBackups(db);
    await db
      .update(backups)
      .set({ deletedAt: new Date(AT) })
      .where(eq(backups.id, doubtful ?? 0));

    expect(before).toStrictEqual({
      inDoubt: true,
      backups: [
        {
          id: manual,
          kind: 'manual',
          startedAt: AT,
          objectName: backupName('manual', AT),
          sizeBytes: null,
        },
        {
          id: doubtful,
          kind: 'weekly',
          startedAt: daysBefore(1),
          objectName: backupName('weekly', daysBefore(1)),
          sizeBytes: 3,
        },
        {
          id: oldest,
          kind: 'weekly',
          startedAt: daysBefore(2),
          objectName: backupName('weekly', daysBefore(2)),
          sizeBytes: 3,
        },
      ],
    });
    expect(await storedBackups(db)).toMatchObject({
      inDoubt: false,
      backups: [{ id: manual }, { id: oldest }],
    });
  });

  it('[TRV-50] gives the latest backup attempt, done or failed, or none before the first', async () => {
    const none = await lastBackup(db);
    await insertFailed(AT, 'upload_failed');
    await insertDone(daysBefore(1));

    expect(none).toBeNull();
    expect(await lastBackup(db)).toStrictEqual({
      kind: 'weekly',
      status: 'failed',
      startedAt: AT,
      finishedAt: AT,
      sizeBytes: null,
      failureCause: 'upload_failed',
    });
  });

  it('[CL-DSN-07] gives the fingerprint horizon in days: the backups kept times the backup interval, a week or a day', async () => {
    const byDefault = await fingerprintHorizon(db);
    await override('backups.kept', 3);
    const weekly = await fingerprintHorizon(db);
    await override('backups.weekday', 'every_day');
    const daily = await fingerprintHorizon(db);
    await override('backups.weekday', 'sunday');

    expect([byDefault, weekly, daily, await fingerprintHorizon(db)]).toStrictEqual([56, 21, 3, 21]);
  });

  it('[CL-TRV-04] names a backup file by its creation instant in UTC to the second and its kind', () => {
    const weekly = toEpochMs(Date.UTC(2026, 10, 16, 4, 0, 0, 999));
    const beforeUpdate = toEpochMs(Date.UTC(2027, 0, 2, 23, 59, 58));

    expect([backupName('weekly', weekly), backupName('before_update', beforeUpdate)]).toStrictEqual(
      [
        'egoscope-backup-20261116T040000Z-weekly.bin',
        'egoscope-backup-20270102T235958Z-before_update.bin',
      ],
    );
  });
});
