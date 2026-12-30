import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createFakeBackupStorage } from '@/lib/backup-storage';
import { backups, createTestDatabase, incidents, journalEntries, outboxFacts } from '@/lib/db';
import { open } from '@/lib/incidents';
import { DATABASE_TEST_TIMEOUT_MS } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { backupName, pruneBackups, storedBackups } from './prune';
import { callStorage } from './storage-calls';

import type { BackupStorageError, FakeBackupStorage } from '@/lib/backup-storage';
import type { Database } from '@/lib/db';
import type { EpochMs } from '@/lib/time';

// Monday 16 November 2026, 04:00 UTC: the first pass of a new installation.
const AT = toEpochMs(Date.UTC(2026, 10, 16, 4));
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const MAX_FILE_BYTES = 50_000_000;
const CONTEXT = { deadline: toEpochMs(AT + DAY_MS), signal: new AbortController().signal };
const PASS_ID = '2f6a9c14-7b3d-4e58-9a01-c4d7e8b2f590';
const NOTHING = { aligned: 0, deleted: 0, inDoubt: false };
const VERIFICATION_FAILED = { kind: 'backup_failed', cause: 'verification_failed' } as const;
const OPEN = { causeKey: 'verification_failed', status: 'open' };

/** The instant `days` days before the test's instant. */
const daysBefore = (days: number): EpochMs => toEpochMs(AT - days * DAY_MS);

describe(
  'the purge on a storage without a container',
  { timeout: DATABASE_TEST_TIMEOUT_MS },
  () => {
    let db: Database;
    let storage: FakeBackupStorage;

    beforeEach(async () => {
      onTestFinished(installFakeClock(fixedClock(AT)));
      const database = await createTestDatabase();
      onTestFinished(database.close);
      db = database.db;
      storage = createFakeBackupStorage({ maxFileBytes: MAX_FILE_BYTES });
    }, DATABASE_TEST_TIMEOUT_MS);

    const prune = async () => pruneBackups(db, { storage, context: CONTEXT, passId: PASS_ID });
    const insertDone = async (at: EpochMs, extra: Partial<typeof backups.$inferInsert> = {}) => {
      await db.insert(backups).values({
        kind: 'weekly',
        status: 'done',
        startedAt: new Date(at),
        finishedAt: new Date(at),
        objectName: backupName('weekly', at),
        sizeBytes: 3,
        ...extra,
      });
    };
    const insertFailed = async (at: EpochMs) => {
      await db.insert(backups).values({
        kind: 'weekly',
        status: 'failed',
        startedAt: new Date(at),
        finishedAt: new Date(at),
        failureCause: 'upload_failed',
      });
    };
    const register = async () => db.select().from(backups).orderBy(asc(backups.startedAt));
    const incidentRows = async () =>
      db.select({ causeKey: incidents.causeKey, status: incidents.status }).from(incidents);
    const facts = async () =>
      db.select({ kind: outboxFacts.kind, passId: outboxFacts.passId }).from(outboxFacts);
    const messages = async () => {
      const entries = await db
        .select({ messageKey: journalEntries.messageKey })
        .from(journalEntries)
        .orderBy(asc(journalEntries.id));
      return entries.map(({ messageKey }) => messageKey);
    };

    it.each<[string, readonly (() => Promise<void>)[]]>([
      ['an empty register', []],
      [
        'a register that holds only a failed attempt and a deleted backup',
        [
          async () => insertFailed(daysBefore(2)),
          async () => insertDone(daysBefore(9), { deletedAt: new Date(daysBefore(1)) }),
        ],
      ],
    ])(
      '[TRV-50] [TRV-45] [CL-TRV-04] opens no incident, writes nothing and creates no container with %s',
      async (_register, inserts) => {
        for (const insert of inserts) {
          await insert();
        }
        const before = await register();

        await expect(prune()).resolves.toStrictEqual(NOTHING);

        expect({
          register: await register(),
          incidents: await incidentRows(),
          facts: await facts(),
          messages: await messages(),
        }).toStrictEqual({ register: before, incidents: [], facts: [], messages: [] });
        await expect(storage.list(CONTEXT)).resolves.toMatchObject({
          ok: false,
          error: { kind: 'not_found' },
        });
      },
    );

    it('[TRV-50] [TRV-45] [CL-TRV-04] opens "backup failed" when the container of a stored backup is gone', async () => {
      await insertDone(daysBefore(7));

      await expect(prune()).resolves.toStrictEqual(NOTHING);

      await expect(incidentRows()).resolves.toStrictEqual([OPEN]);
      await expect(facts()).resolves.toStrictEqual([{ kind: 'incident_opened', passId: PASS_ID }]);
    });

    it.each<BackupStorageError>([
      { kind: 'unavailable' },
      { kind: 'unauthorized', cause: 'not_configured' },
    ])(
      '[TRV-50] [CL-TRV-04] opens "backup failed" on another listing error ($kind), with an empty register',
      async (error) => {
        storage.failNext('list', error);

        await expect(prune()).resolves.toStrictEqual(NOTHING);

        await expect(incidentRows()).resolves.toStrictEqual([OPEN]);
      },
    );

    it('[TRV-50] [CL-TRV-04] opens "backup failed" when the quota guard defers the listing, with an empty register', async () => {
      const access = { storage, context: CONTEXT };
      storage.failNext('list', { kind: 'rate_limited' }, toEpochMs(AT + HOUR_MS));
      // The refusal of this call holds the next ones back.
      await callStorage(db, access, async () => storage.list(CONTEXT));

      await expect(prune()).resolves.toStrictEqual(NOTHING);

      await expect(
        db
          .select({ causeKey: incidents.causeKey, status: incidents.status })
          .from(incidents)
          .where(eq(incidents.kind, 'backup_failed')),
      ).resolves.toStrictEqual([OPEN]);
    });

    it('[TRV-45] [TRV-50] [CL-TRV-04] leaves open an incident of this cause that was open before', async () => {
      await db.transaction(async (tx) => open(tx, VERIFICATION_FAILED));

      await expect(prune()).resolves.toStrictEqual(NOTHING);

      await expect(incidentRows()).resolves.toStrictEqual([OPEN]);
    });

    it('[TRV-50] [TRV-45] [CL-TRV-04] leaves no "backup failed" in the journal of a first pass, the purge then the backup, and one stored backup', async () => {
      vi.stubEnv('BACKUP_ENCRYPTION_KEY', Buffer.alloc(32, 3).toString('base64'));
      vi.resetModules();
      const { runBackup } = await import('./backup');

      await prune();
      const outcome = await runBackup(db, {
        kind: 'weekly',
        storage,
        context: CONTEXT,
        passId: PASS_ID,
      });

      expect(outcome.ok).toBe(true);
      await expect(messages()).resolves.toStrictEqual(['backup_stored']);
      await expect(incidentRows()).resolves.toStrictEqual([]);
      await expect(storedBackups(db)).resolves.toMatchObject({ backups: [{ kind: 'weekly' }] });
    });
  },
);
