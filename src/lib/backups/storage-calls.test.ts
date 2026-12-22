import { asc, eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createFakeBackupStorage } from '@/lib/backup-storage';
import {
  createTestDatabase,
  journalEntries,
  journalTechnicalDetails,
  outboxFacts,
  parameterOverrides,
  quotaHolds,
  quotaUsage,
} from '@/lib/db';
import { list } from '@/lib/journal';
import { DATABASE_TEST_TIMEOUT_MS } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { pruneBackups } from './prune';
import { callStorage } from './storage-calls';

import type { StorageCallAccess } from './storage-calls';
import type { BackupStorageError, FakeBackupStorage } from '@/lib/backup-storage';
import type { Database } from '@/lib/db';

// Monday 16 November 2026, 04:00 UTC.
const AT = toEpochMs(Date.UTC(2026, 10, 16, 4));
const HOUR_MS = 3_600_000;
const CONTEXT = { deadline: toEpochMs(AT + HOUR_MS), signal: new AbortController().signal };
const MAX_FILE_BYTES = 50_000_000;
const LIMIT_MEGABYTES = 1;
const LIMIT_BYTES = 1_000_000;
const UNAVAILABLE = { kind: 'unavailable' } as const;
const TOKEN_REJECTED = { kind: 'unauthorized', cause: 'token_rejected' } as const;
const NOT_CONFIGURED = { kind: 'unauthorized', cause: 'not_configured' } as const;
const PAGE_SIZE = 20;
const REQUESTS_PER_HOUR = 'quotas.backupStorage.requestsPerHour';
const NO_REFERENCE = { incidentId: null, taskRunId: null };
const FAILED_CALL = {
  messageKey: 'service_call_failed',
  category: 'service_failure',
  level: 'warning',
  messageParams: { service: 'backup_storage' },
  ...NO_REFERENCE,
};
const FAILED_CALL_SENTENCE =
  'A call to the backup storage failed. The work that needs it is kept and tried again later; nothing is lost. What to do: nothing if it happens once; if it lasts, an incident opens and says what to do.';
const REPOSITORY_MARKER = 'marker-owner/marker-private-repository';
const TOKEN_MARKER = 'marker-token-value-7f3a91';

describe('a call to the backup storage', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let fake: FakeBackupStorage;
  let backup: StorageCallAccess;
  let check: StorageCallAccess;

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(AT)));
    const database = await createTestDatabase();
    onTestFinished(database.close);
    db = database.db;
    fake = createFakeBackupStorage({ maxFileBytes: MAX_FILE_BYTES });
    backup = { storage: fake, context: CONTEXT };
    check = { ...backup, recording: 'counted_only' };
  }, DATABASE_TEST_TIMEOUT_MS);

  /** Every entry of the journal, oldest first, with its technical details. */
  const stored = async () =>
    db
      .select({
        messageKey: journalEntries.messageKey,
        category: journalEntries.category,
        level: journalEntries.level,
        messageParams: journalEntries.messageParams,
        incidentId: journalEntries.incidentId,
        taskRunId: journalEntries.taskRunId,
        details: journalTechnicalDetails.details,
      })
      .from(journalEntries)
      .leftJoin(
        journalTechnicalDetails,
        eq(journalTechnicalDetails.journalEntryId, journalEntries.id),
      )
      .orderBy(asc(journalEntries.id));
  const listed = async (access: StorageCallAccess = backup) =>
    callStorage(db, access, async () => fake.list(CONTEXT));

  it.each<{ what: string; prepare: () => void; error: BackupStorageError; errorCode: string }>([
    {
      what: 'an unreachable or failing storage',
      prepare: () => {
        fake.failNext('list', UNAVAILABLE);
      },
      error: UNAVAILABLE,
      errorCode: 'unavailable',
    },
    {
      what: 'a token that the storage rejects',
      prepare: () => {
        fake.setAccess('token_expired');
      },
      error: TOKEN_REJECTED,
      errorCode: 'unauthorized',
    },
  ])(
    '[TRV-41] [TRV-44] journals one failed call for $what, with the service and the error kind alone, and returns the failure unchanged',
    async ({ prepare, error, errorCode }) => {
      prepare();
      const result = await listed();

      expect(result).toStrictEqual({ ok: false, error });
      expect(await stored()).toStrictEqual([
        { ...FAILED_CALL, details: { service: 'backup_storage', errorCode } },
      ]);
    },
  );

  it('[TRV-41] journals each failed call, and the quota guard counts the call once', async () => {
    fake.failNext('list', UNAVAILABLE);
    await listed();
    const counted = await db
      .select({ used: quotaUsage.used, limitKey: quotaUsage.limitKey })
      .from(quotaUsage);
    fake.failNext('list', UNAVAILABLE);
    await listed();

    expect(counted).toContainEqual({ used: 1, limitKey: REQUESTS_PER_HOUR });
    const entries = await stored();
    expect(entries.map((entry) => entry.messageKey)).toStrictEqual([
      'service_call_failed',
      'service_call_failed',
    ]);
  });

  it('[TRV-41] journals the failed listing of a rotation before the incident that it opens', async () => {
    fake.failNext('list', UNAVAILABLE);

    const rotation = await pruneBackups(db, { ...backup });

    expect(rotation).toStrictEqual({ aligned: 0, deleted: 0, inDoubt: false });
    const entries = await stored();
    expect(entries.map((entry) => entry.messageKey)).toStrictEqual([
      'service_call_failed',
      'incident_opened',
    ]);
    expect(entries[0]).toStrictEqual({
      ...FAILED_CALL,
      details: { service: 'backup_storage', errorCode: 'unavailable' },
    });
  });

  it('[TRV-41] [CL-TRV-10] shows the entry in the journal as the sentence of the catalog, naming the backup storage', async () => {
    fake.failNext('list', UNAVAILABLE);
    await listed();
    const page = await list(db, { timeZone: 'Europe/Paris', pageSize: PAGE_SIZE });

    expect(page.entries.map(({ messageKey, text }) => ({ messageKey, text }))).toStrictEqual([
      { messageKey: 'service_call_failed', text: FAILED_CALL_SENTENCE },
    ]);
  });

  it.each<{ what: string; run: () => Promise<unknown>; returns: object }>([
    {
      what: 'a call that succeeded',
      run: async () => {
        await fake.ensureContainer(CONTEXT);
        return listed();
      },
      returns: { ok: true, value: [] },
    },
    {
      what: 'a file or container that is not there',
      run: async () => {
        fake.failNext('list', { kind: 'not_found' });
        return listed();
      },
      returns: { ok: false, error: { kind: 'not_found' } },
    },
    {
      what: "the provider's rate limit, which the quota guard records",
      run: async () => {
        fake.failNext('list', { kind: 'rate_limited' }, toEpochMs(AT + HOUR_MS));
        return listed();
      },
      returns: { ok: false, error: { kind: 'rate_limited' } },
    },
    {
      what: 'a configuration that lacks a value, refused before any request',
      run: async () => {
        fake.setAccess('not_configured');
        return listed();
      },
      returns: { ok: false, error: NOT_CONFIGURED },
    },
    {
      what: 'a file that the port refuses as too large',
      run: async () => {
        fake.failNext('list', { kind: 'too_large' });
        return listed();
      },
      returns: { ok: false, error: { kind: 'too_large' } },
    },
    {
      what: 'a file above the size limit, which the quota guard defers',
      run: async () => {
        await db.insert(parameterOverrides).values({
          parameterKey: 'quotas.backupStorage.maxFileMegabytes',
          value: LIMIT_MEGABYTES,
          changedAt: new Date(AT),
        });
        return callStorage(db, { ...backup, bytes: LIMIT_BYTES + 1 }, async () =>
          fake.upload('above.bin', new Uint8Array(LIMIT_BYTES + 1), CONTEXT),
        );
      },
      returns: { ok: false, error: { kind: 'deferred', availableAt: null } },
    },
  ])('[TRV-41] writes no entry for $what', async ({ run, returns }) => {
    expect(await run()).toStrictEqual(returns);
    const entries = await stored();
    expect(entries.filter((entry) => entry.messageKey === FAILED_CALL.messageKey)).toStrictEqual(
      [],
    );
  });

  it('[TRV-41] [TRV-42] writes no entry for a call of the installation check, which answers the owner at once, and one for the same call of a backup', async () => {
    fake.failNext('list', UNAVAILABLE);
    const checked = await listed(check);
    const afterCheck = await stored();
    const requestsOfCheck = await db
      .select({ used: quotaUsage.used, limitKey: quotaUsage.limitKey })
      .from(quotaUsage);
    fake.failNext('list', UNAVAILABLE);
    const made = await listed();

    expect([checked, made]).toStrictEqual([
      { ok: false, error: UNAVAILABLE },
      { ok: false, error: UNAVAILABLE },
    ]);
    expect(afterCheck).toStrictEqual([]);
    expect(requestsOfCheck).toContainEqual({ used: 1, limitKey: REQUESTS_PER_HOUR });
    expect(await stored()).toStrictEqual([
      { ...FAILED_CALL, details: { service: 'backup_storage', errorCode: 'unavailable' } },
    ]);
  });

  it('[TRV-44] [TRV-64] keeps every text of the configuration out of the entry, its sentence and its details, even from an error that carries one', async () => {
    vi.resetModules();
    vi.stubEnv('BACKUP_GITHUB_REPOSITORY', REPOSITORY_MARKER);
    vi.stubEnv('BACKUP_GITHUB_TOKEN', TOKEN_MARKER);
    const fresh = await import('./storage-calls');
    const leaking = {
      kind: 'unavailable' as const,
      detail: `${REPOSITORY_MARKER} ${TOKEN_MARKER}`,
    };
    const error: BackupStorageError = leaking;
    const leaky = {
      ...fake,
      list: async () => {
        await Promise.resolve();
        return {
          ok: false as const,
          error,
          call: { httpRequests: 1, bytesSent: 0, bytesReceived: 0, rateLimitResetsAt: null },
        };
      },
    };

    const result = await fresh.callStorage(db, { ...backup, storage: leaky }, async () =>
      leaky.list(),
    );
    const page = await list(db, {
      timeZone: 'Europe/Paris',
      pageSize: PAGE_SIZE,
      withTechnicalDetails: true,
    });
    const rows = await stored();

    expect(result).toStrictEqual({ ok: false, error });
    expect(rows).toStrictEqual([
      { ...FAILED_CALL, details: { service: 'backup_storage', errorCode: 'unavailable' } },
    ]);
    const everything = JSON.stringify([rows, page.entries]);
    expect(everything).not.toContain(REPOSITORY_MARKER);
    expect(everything).not.toContain(TOKEN_MARKER);
    expect(page.entries).toHaveLength(1);
  });

  /** The rows of each table that the quota guard and the journal read or write. */
  const recorded = async () => ({
    quotaUsage: await db.$count(quotaUsage),
    quotaHolds: await db.$count(quotaHolds),
    parameterOverrides: await db.$count(parameterOverrides),
    journalEntries: await db.$count(journalEntries),
    outboxFacts: await db.$count(outboxFacts),
  });

  it('[TRV-55] [CL-TRV-19] makes a call of the backup before a migration through no table: it succeeds and fails as a value where those tables are gone, which a counted call reaches', async () => {
    const quiet: StorageCallAccess = { ...backup, recording: 'nothing' };
    await fake.ensureContainer(CONTEXT);
    // The tables of the quota guard and of the journal, gone: a call that read or wrote one would throw.
    await db.execute(
      sql`drop table quota_usage, quota_holds, parameter_overrides, journal_entries, outbox_facts cascade`,
    );
    const succeeded = await listed(quiet);
    fake.failNext('list', UNAVAILABLE);
    const failed = await listed(quiet);

    expect([succeeded, failed]).toStrictEqual([
      { ok: true, value: [] },
      { ok: false, error: UNAVAILABLE },
    ]);
    // A counted call reads the quota tables, which are gone: undefined_table.
    await expect(listed()).rejects.toMatchObject({ cause: { code: '42P01' } });
  });

  it('[TRV-55] [TRV-41] counts no call of the backup before a migration and journals none of its failures, while the same calls of a backup are counted and journaled', async () => {
    const quiet: StorageCallAccess = { ...backup, recording: 'nothing' };
    await fake.ensureContainer(CONTEXT);
    const before = await recorded();
    await listed(quiet);
    fake.failNext('list', UNAVAILABLE);
    await listed(quiet);
    const afterQuiet = await recorded();
    await listed();
    fake.failNext('list', UNAVAILABLE);
    await listed();

    expect(before).toStrictEqual({
      quotaUsage: 0,
      quotaHolds: 0,
      parameterOverrides: 0,
      journalEntries: 0,
      outboxFacts: 0,
    });
    expect(afterQuiet).toStrictEqual(before);
    const counted = await db
      .select({ used: quotaUsage.used, limitKey: quotaUsage.limitKey })
      .from(quotaUsage);
    expect(counted).toContainEqual({ used: 2, limitKey: REQUESTS_PER_HOUR });
    expect(await stored()).toStrictEqual([
      { ...FAILED_CALL, details: { service: 'backup_storage', errorCode: 'unavailable' } },
    ]);
  });
});
