import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  backups,
  createTestDatabase,
  databaseActivityMinutes,
  databaseSizeSamples,
  drafts,
  incidents,
  installation,
  journalEntries,
  loginFailures,
  outboxFacts,
  parameterOverrides,
  profileValueVersions,
  quotaUsage,
  restoreReports,
  sessions,
  taskRuns,
  withdrawalFingerprints,
} from '@/lib/db';
import { record } from '@/lib/journal';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertAwaitingCase,
  insertEventType,
  insertLeagueSeason,
  insertPlayer,
  insertTrackedCase,
  insertTrend,
  insertValueVersion,
  MEDIA_STORM,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs, toIsoDate } from '@/lib/time';

import { purge } from './purge';

import type { FakeBackupStorage } from '@/lib/backup-storage';
import type { Database } from '@/lib/db';
import type { TaskContext } from '@/lib/scheduler';

const PROCESS_FAKE = Symbol.for('egoscope.runtime-cache.process-fake');
const SHARED_STORAGE = Symbol.for('egoscope.backup-storage.fake');
const DAY = 86_400_000;
// Wednesday 2 December 2026, 03:00 UTC: 04:00 in Paris, but still 1 December, 19:00, in Los
// Angeles, the owner's zone of these tests.
const AT = toEpochMs(Date.UTC(2026, 11, 2, 3));
const daysBefore = (days: number) => new Date(AT - days * DAY);
const RETENTION_DAYS = 30;
const PASS = '00000000-0000-4000-8000-000000000003';
const SEASON = '2024-25';
// The one backup in the storage, made 60 days before the purge.
const LISTED_BACKUP = 'egoscope-backup-20261003T030000Z-weekly.bin';
// A later one, which the prune keeps in its place when it keeps one alone.
const LATER_BACKUP = 'egoscope-backup-20261130T040000Z-weekly.bin';
const CALL = { deadline: toEpochMs(AT + DAY), signal: new AbortController().signal };

/** A pass of the scheduler over the purge of the application, on the process's fake cache and storage. */
async function load() {
  vi.resetModules();
  vi.stubEnv('EGOSCOPE_FAKES', 'runtime-cache,backup-storage');
  vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_test');
  vi.stubGlobal(PROCESS_FAKE, undefined);
  vi.stubGlobal(SHARED_STORAGE, undefined);
  const { execute } = await import('@/lib/scheduler');
  const { fakeBackupStorage } = await import('@/lib/backup-storage');
  const { registry } = await import('./registry');
  const { purge: purgeChunk } = await import('./purge');
  // The pass runs the purge alone: the backup task, due in this world, has tests of its own.
  const tasks = registry(1).filter(({ key }) => key === 'purge');
  return { execute, tasks, purgeChunk, storage: fakeBackupStorage() };
}

describe('the data purge', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(installFakeClock(fixedClock(AT)));
    await db.insert(parameterOverrides).values([
      { parameterKey: 'journal.retentionDays', value: RETENTION_DAYS },
      { parameterKey: 'display.timeZone', value: 'America/Los_Angeles' },
    ]);
    return database.close;
  }, DATABASE_TEST_TIMEOUT_MS);

  /** The context of the chunk of the run `runId` that resumes at `cursor`. */
  const chunkContext = (cursor: string | null, runId: number): TaskContext => ({
    db,
    now: AT,
    budget: { endsAt: toEpochMs(AT + DAY) },
    passId: PASS,
    cursor,
    trigger: 'scheduled',
    runId,
  });

  /** Counts the transactions of `db` that are open, from now on: the answer gives their number. */
  function watchTransactions(): () => number {
    let open = 0;
    const transaction = db.transaction.bind(db);
    vi.spyOn(db, 'transaction').mockImplementation(async (work, config) => {
      open += 1;
      try {
        return await transaction(work, config);
      } finally {
        open -= 1;
      }
    });
    return () => open;
  }

  const purgeEntries = async () =>
    db
      .select({
        taskRunId: journalEntries.taskRunId,
        params: journalEntries.messageParams,
      })
      .from(journalEntries)
      .where(eq(journalEntries.messageKey, 'data_purged'));
  const purgeRuns = async () =>
    db
      .select({ id: taskRuns.id, result: taskRuns.result })
      .from(taskRuns)
      .where(eq(taskRuns.taskKey, 'purge'));

  const sampledDays = async () => {
    const samples = await db
      .select()
      .from(databaseSizeSamples)
      .orderBy(asc(databaseSizeSamples.sampledOn));
    return samples.map(({ sampledOn }) => sampledOn);
  };

  /** What each area keeps of the rows that `seedEveryArea` gives it. */
  async function kept() {
    const journal = await db
      .select({ at: journalEntries.occurredAt })
      .from(journalEntries)
      .where(eq(journalEntries.messageKey, 'trigger_refused'));
    const incidentRows = await db.select().from(incidents);
    const draftRows = await db.select().from(drafts);
    const sessionRows = await db.select().from(sessions);
    const facts = await db.select().from(outboxFacts);
    const backupRuns = await db
      .select({ finishedAt: taskRuns.finishedAt })
      .from(taskRuns)
      .where(eq(taskRuns.taskKey, 'backup'));
    const usage = await db.select().from(quotaUsage);
    const reports = await db.select({ at: restoreReports.restoredAt }).from(restoreReports);
    const fingerprints = await db
      .select({ createdAt: withdrawalFingerprints.createdAt })
      .from(withdrawalFingerprints);
    const register = await db
      .select({ name: backups.objectName, deletedAt: backups.deletedAt })
      .from(backups);
    const versions = await db
      .select({ effectiveAt: profileValueVersions.effectiveAt })
      .from(profileValueVersions);
    return {
      journal: journal.map(({ at }) => at),
      incidents: incidentRows.map(({ causeKey }) => causeKey),
      drafts: draftRows.map(({ text }) => text),
      sessions: sessionRows.map(({ device }) => device),
      loginFailures: await db.$count(loginFailures),
      outbox: facts.map(({ lot2SubjectId }) => lot2SubjectId),
      runs: backupRuns.map(({ finishedAt }) => finishedAt),
      usage: usage.map(({ periodStartAt }) => periodStartAt),
      versions: versions.map(({ effectiveAt }) => effectiveAt),
      restoreReports: reports.map(({ at }) => at),
      fingerprints: fingerprints.map(({ createdAt }) => createdAt),
      register,
      samples: await sampledDays(),
      oldMinutes: await db.$count(
        databaseActivityMinutes,
        eq(databaseActivityMinutes.instanceId, 'instance-a'),
      ),
    };
  }

  /**
   * The rows of the backups and of the ledger: a restore report past the retention and one
   * kept, a listed backup that the register lacks, a fingerprint made before it and one made
   * after it, both past the horizon of 56 days, and a first start past the reminder's 30 days.
   */
  async function seedBackupsAndLedger(storage: FakeBackupStorage): Promise<void> {
    const report = (days: number) => ({
      restoredAt: daysBefore(days),
      backupCreatedAt: daysBefore(days + 1),
      sourceKind: 'full_export' as const,
      tableCounts: {},
      playersDeletedAgain: 0,
      eventsWithdrawnAgain: 0,
      ledgerCarriedOver: true,
      olderThanHorizon: false,
      consistencyCheckPassed: true,
    });
    await db.insert(restoreReports).values([report(31), report(29)]);
    await storage.ensureContainer(CALL);
    await storage.upload(LISTED_BACKUP, new Uint8Array([1, 2, 3]), CALL);
    await db.insert(withdrawalFingerprints).values([
      { fingerprint: Buffer.alloc(32, 1), createdAt: daysBefore(61) },
      { fingerprint: Buffer.alloc(32, 2), createdAt: daysBefore(58) },
    ]);
    await db.insert(installation).values({ id: 1, firstStartedAt: daysBefore(61) });
  }

  /** One row of each area past its retention, and one row of each kept. */
  async function seedEveryArea(storage: FakeBackupStorage): Promise<void> {
    await seedBackupsAndLedger(storage);
    await db.transaction(async (tx) => {
      await record(tx, { messageKey: 'trigger_refused', occurredAt: toEpochMs(AT - 31 * DAY) });
      await record(tx, { messageKey: 'trigger_refused', occurredAt: toEpochMs(AT - 29 * DAY) });
    });
    await db.insert(incidents).values([
      {
        kind: 'task_not_run',
        causeKey: 'backup',
        status: 'closed',
        openedAt: daysBefore(32),
        closedAt: daysBefore(31),
      },
      {
        kind: 'task_not_run',
        causeKey: 'purge',
        status: 'closed',
        openedAt: daysBefore(30),
        closedAt: daysBefore(29),
      },
    ]);
    // A draft past its own retention, `display.draftRetentionDays`, a month at most.
    await db.insert(drafts).values({
      kind: 'exploration_response',
      text: 'An old paste',
      updatedAt: daysBefore(40),
      originDevice: 'Phone',
    });
    await db.insert(sessions).values([
      { tokenHash: Buffer.alloc(32, 1), device: 'Phone', expiresAt: daysBefore(1) },
      { tokenHash: Buffer.alloc(32, 2), device: 'Laptop', expiresAt: new Date(AT + DAY) },
    ]);
    await db.insert(loginFailures).values({ occurredAt: daysBefore(1) });
    await db.insert(outboxFacts).values([
      { kind: 'alert_sheet_produced', lot2SubjectId: 1, createdAt: daysBefore(31) },
      { kind: 'alert_sheet_produced', lot2SubjectId: 2, createdAt: daysBefore(29) },
    ]);
    const finished = (days: number) => ({
      taskKey: 'backup' as const,
      trigger: 'scheduled' as const,
      dueAt: daysBefore(days),
      startedAt: daysBefore(days),
      finishedAt: daysBefore(days),
      result: 'succeeded' as const,
      passId: PASS,
    });
    await db.insert(taskRuns).values([finished(31), finished(29)]);
    const usage = (days: number) => ({
      limitKey: 'quotas.statsSource.requestsPerDay',
      periodStartAt: daysBefore(days),
      used: 1,
    });
    await db.insert(quotaUsage).values([usage(31), usage(29)]);
    // The cut-off, 2 November at 03:00 UTC, falls on 1 November in Los Angeles and on 2
    // November in Paris: the sample of 1 November stays only in the owner's zone.
    await db.insert(databaseSizeSamples).values([
      { sampledOn: toIsoDate('2026-10-31'), sizeBytes: 1 },
      { sampledOn: toIsoDate('2026-11-01'), sizeBytes: 2 },
    ]);
    await db
      .insert(databaseActivityMinutes)
      .values({ minuteAt: new Date(Date.UTC(2026, 9, 31, 23, 59)), instanceId: 'instance-a' });
    // A trend of the historical-only view with two versions and a tracked case, created between
    // them, whose measured game started long before the purge and whose forecast is settled
    // (none): it no longer needs them, so the older version goes and the newer stays.
    await insertEventType(db);
    const trend = await insertTrend(db, { eventTypeId: MEDIA_STORM, view: 'historical_only' });
    await insertValueVersion(db, {
      subject: { trendId: trend.id },
      effectiveAt: toEpochMs(AT - 2 * DAY),
    });
    await insertValueVersion(db, {
      subject: { trendId: trend.id },
      effectiveAt: toEpochMs(AT - DAY),
    });
    const gameIds = await insertLeagueSeason(db, SEASON);
    const gameId = gameIds.values().next().value;
    expect(gameId).toBeGreaterThan(0);
    const player = await insertPlayer(db, { source: 'p01' });
    const waiting = await insertAwaitingCase(db, {
      playerId: player.id,
      overrides: {
        measuredGameId: gameId,
        createdAt: new Date(AT - 1.5 * DAY),
        referenceInstantAt: new Date(AT - 1.5 * DAY),
      },
    });
    await insertTrackedCase(db, {
      caseId: waiting.id,
      overrides: { forecastState: 'none', forecastSource: 'none', forecastFrozenAt: daysBefore(1) },
    });
  }

  it("[TRV-48] [TRV-25] [CL-SEN-18] [CL-DSN-07] [TRV-54] deletes in each area what it keeps past journal.retentionDays, samples the day in the owner's zone, and journals the sum in one entry of the run", async () => {
    const { execute, tasks, storage } = await load();
    await seedEveryArea(storage);

    await execute(db, tasks);

    const runs = await purgeRuns();
    expect(runs).toStrictEqual([{ id: runs[0]?.id, result: 'succeeded' }]);
    expect(await purgeEntries()).toStrictEqual([{ taskRunId: runs[0]?.id, params: { count: 12 } }]);
    expect(await kept()).toStrictEqual({
      journal: [daysBefore(29)],
      // The closed incident kept, and the export reminder, which has one cause.
      incidents: ['purge', ''],
      drafts: [],
      sessions: ['Laptop'],
      loginFailures: 0,
      // The fact kept, and that of the export reminder, which has no Lot 2 subject.
      outbox: [2, null],
      runs: [daysBefore(29)],
      // The usage kept, and that of the listing of the backups.
      usage: [daysBefore(29), new Date(AT)],
      versions: [daysBefore(1)],
      restoreReports: [daysBefore(29)],
      // The prune put the listed backup in the register, which then holds back the later one.
      fingerprints: [daysBefore(58)],
      register: [{ name: LISTED_BACKUP, deletedAt: null }],
      samples: ['2026-11-01', '2026-12-01'],
      oldMinutes: 0,
    });
  });

  it('[TRV-29] [CA-TRV-08] changes nothing when it runs by hand right after its scheduled run: the same rows kept, the same facts, one reminder and no second journal entry', async () => {
    const { execute, tasks, storage } = await load();
    await seedEveryArea(storage);
    const state = async () => ({
      kept: await kept(),
      facts: await db.select().from(outboxFacts).orderBy(asc(outboxFacts.id)),
      openIncidents: await db.select().from(incidents).where(eq(incidents.status, 'open')),
      entries: await purgeEntries(),
    });
    await execute(db, tasks);
    const afterScheduled = await state();

    // What `requestRun` records: a run asked by hand, not started.
    await db
      .insert(taskRuns)
      .values({ taskKey: 'purge', trigger: 'on_demand', dueAt: new Date(AT) });
    await execute(db, tasks);

    expect(await state()).toStrictEqual(afterScheduled);
    const [reminder] = afterScheduled.openIncidents;
    expect(afterScheduled).toMatchObject({
      facts: [
        { kind: 'alert_sheet_produced', lot2SubjectId: 2 },
        { kind: 'incident_opened', incidentId: reminder?.id },
      ],
      openIncidents: [{ kind: 'export_reminder' }],
      entries: [{ params: { count: 12 } }],
    });
    await expect(
      db
        .select({ trigger: taskRuns.trigger, result: taskRuns.result })
        .from(taskRuns)
        .where(eq(taskRuns.taskKey, 'purge'))
        .orderBy(asc(taskRuns.id)),
    ).resolves.toStrictEqual([
      { trigger: 'scheduled', result: 'succeeded' },
      { trigger: 'on_demand', result: 'succeeded' },
    ]);
  });

  it('[TRV-25] writes no data_purged entry when nothing was past its retention, the run still succeeding', async () => {
    const { execute, tasks } = await load();

    await execute(db, tasks);

    const runs = await purgeRuns();
    expect(runs.map(({ result }) => result)).toStrictEqual(['succeeded']);
    expect(await purgeEntries()).toStrictEqual([]);
  });

  it('[TRV-30] works one step a chunk, resumes at the step that its cursor names with what the earlier steps deleted, and fails on a step it does not have', async () => {
    await db.transaction(async (tx) =>
      record(tx, { messageKey: 'trigger_refused', occurredAt: toEpochMs(AT - 31 * DAY) }),
    );
    const [run] = await db
      .insert(taskRuns)
      .values({
        taskKey: 'purge',
        trigger: 'scheduled',
        dueAt: new Date(AT),
        startedAt: new Date(AT),
        passId: PASS,
      })
      .returning({ id: taskRuns.id });
    const runId = run?.id ?? 0;
    const contextOf = (cursor: string | null) => chunkContext(cursor, runId);

    expect({ chunk: await purge(contextOf(null)), entries: await purgeEntries() }).toStrictEqual({
      chunk: { kind: 'more', cursor: '{"step":1,"deleted":1}' },
      entries: [],
    });
    expect({
      chunk: await purge(contextOf('{"step":12,"deleted":1}')),
      entries: await purgeEntries(),
      samples: await sampledDays(),
    }).toStrictEqual({
      chunk: { kind: 'done', result: 'succeeded' },
      entries: [{ taskRunId: runId, params: { count: 1 } }],
      samples: ['2026-12-01'],
    });
    await expect(purge(contextOf('{"step":13,"deleted":0}'))).rejects.toThrow(
      'The purge has no step 13 to resume from.',
    );
  });

  it('[TRV-50] [CL-TRV-04] [TRV-30] prunes the backups with no transaction open while it calls the storage, and adds the deleted ones to what the earlier steps deleted', async () => {
    const { purgeChunk, storage } = await load();
    await db.insert(parameterOverrides).values({ parameterKey: 'backups.kept', value: 1 });
    await storage.ensureContainer(CALL);
    await storage.upload(LISTED_BACKUP, new Uint8Array([1, 2, 3]), CALL);
    await storage.upload(LATER_BACKUP, new Uint8Array([1, 2, 3]), CALL);
    const openTransactions = watchTransactions();
    const calls: (readonly [string, number])[] = [];
    const list = storage.list.bind(storage);
    vi.spyOn(storage, 'list').mockImplementation(async (context) => {
      calls.push(['list', openTransactions()]);
      return list(context);
    });
    const deleteFile = storage.delete.bind(storage);
    vi.spyOn(storage, 'delete').mockImplementation(async (id, context) => {
      calls.push(['delete', openTransactions()]);
      return deleteFile(id, context);
    });

    const chunk = await purgeChunk(chunkContext('{"step":9,"deleted":1}', 1));

    // The listing, the deletion of the older backup, then the listing that confirms it.
    expect({ chunk, calls }).toStrictEqual({
      chunk: { kind: 'more', cursor: '{"step":10,"deleted":2}' },
      calls: [
        ['list', 0],
        ['delete', 0],
        ['list', 0],
      ],
    });
  });
});
