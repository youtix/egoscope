import { asc } from 'drizzle-orm';
import { beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  backups,
  createTestDatabase,
  deletedPlayerEntries,
  exportDownloads,
  incidents,
  installation,
  journalEntries,
  outboxFacts,
  parameterOverrides,
  withdrawalFingerprints,
} from '@/lib/db';
import { DATABASE_TEST_TIMEOUT_MS } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import type { FakeBackupStorage } from '@/lib/backup-storage';
import type { Database } from '@/lib/db';
import type { OverridableKey } from '@/lib/params';
import type { TaskContext } from '@/lib/scheduler';

const SHARED_STORAGE = Symbol.for('egoscope.backup-storage.fake');
const DAY = 86_400_000;
// Wednesday 2 December 2026, 03:00 UTC: the daily purge at 04:00 in Paris.
const AT = toEpochMs(Date.UTC(2026, 11, 2, 3));
const ENDS_AT = toEpochMs(AT + 240_000);
const PASS = '00000000-0000-4000-8000-000000000006';
// The backups of the two last Mondays, at 05:00 in Paris.
const OLDER = {
  name: 'egoscope-backup-20261123T040000Z-weekly.bin',
  startedAt: new Date(Date.UTC(2026, 10, 23, 4)),
};
const NEWER = {
  name: 'egoscope-backup-20261130T040000Z-weekly.bin',
  startedAt: new Date(Date.UTC(2026, 10, 30, 4)),
};
const A_SIGNAL: unknown = expect.any(AbortSignal);
const BYTES = new Uint8Array([1, 2, 3]);
const CALL = { deadline: ENDS_AT, signal: new AbortController().signal };
// The default `backups.exportReminderDays`.
const REMINDER_DAYS = 30;
const LEDGER = [withdrawalFingerprints, deletedPlayerEntries] as const;

const daysBefore = (days: number) => new Date(AT - days * DAY);

/** The steps as a deployment loads them, over the process's fake backup storage. */
async function load() {
  vi.resetModules();
  vi.stubEnv('EGOSCOPE_FAKES', 'runtime-cache,backup-storage');
  const { fakeBackupStorage } = await import('@/lib/backup-storage');
  return { fakeBackupStorage, steps: await import('./purge-backups') };
}

describe('the purge steps of the backups', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let modules: Awaited<ReturnType<typeof load>>;
  let db: Database;

  beforeAll(async () => {
    modules = await load();
  }, DATABASE_TEST_TIMEOUT_MS);

  beforeEach(async () => {
    vi.stubGlobal(SHARED_STORAGE, undefined);
    const database = await createTestDatabase();
    onTestFinished(database.close);
    db = database.db;
    onTestFinished(installFakeClock(fixedClock(AT)));
  }, DATABASE_TEST_TIMEOUT_MS);

  const override = async (key: OverridableKey, value: unknown) =>
    db.insert(parameterOverrides).values({ parameterKey: key, value, changedAt: new Date(AT) });
  /** A stored backup of the register, in doubt when `extra` says that its deletion failed. */
  const insertStored = async (
    backup: Readonly<{ name: string; startedAt: Date }>,
    extra: Partial<typeof backups.$inferInsert> = {},
  ) =>
    db.insert(backups).values({
      kind: 'weekly',
      status: 'done',
      startedAt: backup.startedAt,
      finishedAt: backup.startedAt,
      objectName: backup.name,
      sizeBytes: BYTES.byteLength,
      ...extra,
    });
  const register = async () =>
    db
      .select({
        name: backups.objectName,
        deletedAt: backups.deletedAt,
        doubtSince: backups.deletionFailedAt,
      })
      .from(backups)
      .orderBy(asc(backups.startedAt));
  const incidentRows = async () =>
    db
      .select({
        kind: incidents.kind,
        causeKey: incidents.causeKey,
        status: incidents.status,
        openedAt: incidents.openedAt,
      })
      .from(incidents)
      .orderBy(asc(incidents.id));
  const facts = async () =>
    db.select({ kind: outboxFacts.kind, passId: outboxFacts.passId }).from(outboxFacts);
  const messages = async () => {
    const entries = await db
      .select({ messageKey: journalEntries.messageKey })
      .from(journalEntries)
      .orderBy(asc(journalEntries.id));
    return entries.map(({ messageKey }) => messageKey);
  };

  /** Writes one fingerprint and one deleted-player entry made each of `days` days before. */
  async function insertEntries(days: readonly number[]): Promise<void> {
    for (const table of LEDGER) {
      await db.insert(table).values(
        days.map((age) => ({
          fingerprint: Buffer.alloc(32, age),
          createdAt: daysBefore(age),
        })),
      );
    }
  }

  /** The age in days of the entries left in each table, youngest first. */
  async function ages(): Promise<readonly (readonly number[])[]> {
    const left: number[][] = [];
    for (const table of LEDGER) {
      const rows = await db.select().from(table);
      left.push(
        rows
          .map(({ createdAt }) => (AT - createdAt.getTime()) / DAY)
          .toSorted((first, second) => first - second),
      );
    }
    return left;
  }

  const purgeLedger = async () =>
    db.transaction(async (tx) => modules.steps.purgeLedger(tx, { now: AT }));

  const remind = async () =>
    db.transaction(async (tx) => modules.steps.remindExport(tx, { now: AT, passId: PASS }));

  describe('the backup prune', () => {
    const VERIFICATION_FAILED = {
      kind: 'backup_failed',
      causeKey: 'verification_failed',
      status: 'open',
      openedAt: new Date(AT),
    };
    const OPENED = [{ kind: 'incident_opened', passId: PASS }];
    let storage: FakeBackupStorage;

    beforeEach(async () => {
      storage = modules.fakeBackupStorage();
      await storage.ensureContainer(CALL);
      await override('backups.kept', 1);
    });

    const prune = async () => {
      const context: TaskContext = {
        db,
        now: AT,
        budget: { endsAt: ENDS_AT },
        passId: PASS,
        cursor: null,
        trigger: 'scheduled',
        runId: 1,
      };
      return modules.steps.pruneBackupFiles(context);
    };

    it('[TRV-50] [CL-TRV-04] deletes the backups beyond backups.kept, within the budget of the pass, and gives their number', async () => {
      await storage.upload(OLDER.name, BYTES, CALL);
      await storage.upload(NEWER.name, BYTES, CALL);
      const list = vi.spyOn(storage, 'list');

      await expect(prune()).resolves.toBe(1);

      expect(list.mock.calls[0]).toStrictEqual([{ deadline: ENDS_AT, signal: A_SIGNAL }]);
      await expect(storage.list(CALL)).resolves.toMatchObject({
        ok: true,
        value: [{ name: NEWER.name }],
      });
      await expect(register()).resolves.toStrictEqual([
        { name: OLDER.name, deletedAt: new Date(AT), doubtSince: null },
        { name: NEWER.name, deletedAt: null, doubtSince: null },
      ]);
      await expect(incidentRows()).resolves.toStrictEqual([]);
    });

    it('[TRV-50] [CL-TRV-04] [TRV-41] deletes nothing when the storage cannot be listed, and opens "backup failed" in the pass, the failed call journaled once', async () => {
      storage.failNext('list', { kind: 'unavailable' });

      await expect(prune()).resolves.toBe(0);

      expect({
        incidents: await incidentRows(),
        facts: await facts(),
        messages: await messages(),
      }).toStrictEqual({
        incidents: [VERIFICATION_FAILED],
        facts: OPENED,
        messages: ['service_call_failed', 'incident_opened'],
      });
    });

    it('[CL-TRV-04] [CL-DSN-07] leaves the backups beyond the count in doubt while the storage is not configured, no call having failed', async () => {
      await insertStored(OLDER);
      await insertStored(NEWER);
      storage.setAccess('not_configured');

      await expect(prune()).resolves.toBe(0);

      expect({
        register: await register(),
        incidents: await incidentRows(),
        messages: await messages(),
      }).toStrictEqual({
        register: [
          { name: OLDER.name, deletedAt: null, doubtSince: new Date(AT) },
          { name: NEWER.name, deletedAt: null, doubtSince: null },
        ],
        incidents: [VERIFICATION_FAILED],
        messages: ['incident_opened'],
      });
    });
  });

  describe('the withdrawal ledger', () => {
    it('[CL-DSN-07] [DSN-29] erases the entries past the default horizon of 56 days, keeps the younger ones, and neither counts nor journals what it erased', async () => {
      await insertEntries([55, 57]);

      await expect(purgeLedger()).resolves.toBe(0);

      await expect(ages()).resolves.toStrictEqual([[55], [55]]);
      await expect(messages()).resolves.toStrictEqual([]);
    });

    it('[CL-DSN-07] shortens the horizon to 8 days when the backup runs every day', async () => {
      await override('backups.weekday', 'every_day');
      await insertEntries([7, 9]);

      await expect(purgeLedger()).resolves.toBe(0);

      await expect(ages()).resolves.toStrictEqual([[7], [7]]);
    });

    it('[CL-DSN-07] keeps an entry past the horizon while a stored backup of the register may hold its event', async () => {
      const name = 'egoscope-backup-20260923T030000Z-weekly.bin';
      await insertStored({ name, startedAt: daysBefore(70) });
      await insertEntries([60, 75]);

      await expect(purgeLedger()).resolves.toBe(0);

      await expect(ages()).resolves.toStrictEqual([[60], [60]]);
    });

    it('[CL-DSN-07] erases nothing while the register is in doubt', async () => {
      await insertStored(NEWER, { deletionFailedAt: new Date(AT) });
      await insertEntries([100]);

      await expect(purgeLedger()).resolves.toBe(0);

      await expect(ages()).resolves.toStrictEqual([[100], [100]]);
    });
  });

  describe('the export reminder', () => {
    beforeEach(async () => {
      await db
        .insert(installation)
        .values({ id: 1, firstStartedAt: daysBefore(REMINDER_DAYS + 1) });
    });

    it('[TRV-54] [CL-TRV-22] opens the reminder in the pass, since the end of the delay, once the delay has passed without a full export, and only once', async () => {
      await expect(remind()).resolves.toBe(0);
      await expect(remind()).resolves.toBe(0);

      expect({ incidents: await incidentRows(), facts: await facts() }).toStrictEqual({
        incidents: [
          { kind: 'export_reminder', causeKey: '', status: 'open', openedAt: daysBefore(1) },
        ],
        facts: [{ kind: 'incident_opened', passId: PASS }],
      });
    });

    it('[TRV-54] [CL-TRV-22] opens nothing while a full export was downloaded within the delay', async () => {
      await db
        .insert(exportDownloads)
        .values({ kind: 'full', downloadedAt: daysBefore(REMINDER_DAYS - 1) });

      await expect(remind()).resolves.toBe(0);

      await expect(incidentRows()).resolves.toStrictEqual([]);
    });
  });
});
