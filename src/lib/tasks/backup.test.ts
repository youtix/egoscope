import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  backups,
  createTestDatabase,
  incidents,
  journalEntries,
  parameterOverrides,
  taskRuns,
} from '@/lib/db';
import { DATABASE_TEST_TIMEOUT_MS } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import type { FakeBackupStorage } from '@/lib/backup-storage';
import type { Database, DatabaseResult } from '@/lib/db';
import type { TaskContext, TaskRunTrigger } from '@/lib/scheduler';
import type { FixedClock } from '@/lib/time';

/** What `after` takes: a promise, or a callback that Next.js calls once the response is sent. */
type AfterTask = Promise<unknown> | (() => unknown);

const scheduled = vi.hoisted(() => ({ after: vi.fn<(task: AfterTask) => void>() }));
vi.mock(import('next/server'), () => scheduled);

// The direct connection, which each test points at its own database.
const harness = vi.hoisted(() => ({ getDirectDb: vi.fn<() => Promise<DatabaseResult>>() }));
vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDirectDb: harness.getDirectDb,
}));

const PROCESS_FAKE = Symbol.for('egoscope.runtime-cache.process-fake');
const SHARED_STORAGE = Symbol.for('egoscope.backup-storage.fake');
const KEY_TEXT = Buffer.alloc(32, 3).toString('base64');
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
// Monday 7 December 2026, 05:00 in Paris: an occurrence of the weekly backup.
const AT = toEpochMs(Date.UTC(2026, 11, 7, 4));
// The purge of the same day, at 04:00 in Paris.
const PURGE_AT = toEpochMs(AT - HOUR);
const ENDS_AT = toEpochMs(AT + 4 * MINUTE);
// `scheduler.missedRunMarginHours`, 2 hours by default.
const MARGIN = 2 * HOUR;
const PASS = '00000000-0000-4000-8000-000000000005';
const WEEKLY_NAME = 'egoscope-backup-20261207T040000Z-weekly.bin';
const MANUAL_NAME = 'egoscope-backup-20261207T040000Z-manual.bin';
const OLDER_NAME = 'egoscope-backup-20261130T040000Z-weekly.bin';
const CALL = { deadline: ENDS_AT, signal: new AbortController().signal };
const A_SIGNAL: unknown = expect.any(AbortSignal);
const UNAVAILABLE = { kind: 'unavailable' } as const;
const SUCCEEDED = { kind: 'done', result: 'succeeded' };
const FAILED = { kind: 'done', result: 'failed' };

/** The task as a deployment loads it, over the process's fakes, with the backup key `key`. */
async function load(key: string = KEY_TEXT) {
  vi.resetModules();
  vi.stubEnv('BACKUP_ENCRYPTION_KEY', key);
  vi.stubEnv('EGOSCOPE_FAKES', 'runtime-cache,backup-storage');
  vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_test');
  vi.stubGlobal(PROCESS_FAKE, undefined);
  vi.stubGlobal(SHARED_STORAGE, undefined);
  // The backup itself runs as it is; the mock only lets a test see its calls. It is registered
  // at each load, since a mock keeps the module that it wrapped first, and so its backup key.
  vi.doMock(import('@/lib/backups'), async (importOriginal) => {
    const original = await importOriginal();
    return { ...original, runBackup: vi.fn(original.runBackup) };
  });
  const { fakeBackupStorage } = await import('@/lib/backup-storage');
  const { runBackup } = await import('@/lib/backups');
  const { runBackupTask } = await import('./backup');
  return { runBackupTask, runBackup: vi.mocked(runBackup), storage: fakeBackupStorage() };
}

/** The scheduler and the registry of the same deployment as the last `load`. */
async function loadScheduler() {
  const { execute, requestRun } = await import('@/lib/scheduler');
  const { PRODUCTION_HANDLERS, registry } = await import('./registry');
  const { notYetImplemented } = await import('./not-yet-implemented');
  return { execute, requestRun, PRODUCTION_HANDLERS, registry, notYetImplemented };
}

/** The names of the files that `storage` holds. */
async function filesOf(storage: FakeBackupStorage): Promise<readonly string[]> {
  const listed = await storage.list(CALL);
  return listed.ok ? listed.value.map(({ name }) => name) : [];
}

describe('the backup task', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let direct: Database;
  let clock: FixedClock;

  beforeEach(async () => {
    const database = await createTestDatabase();
    onTestFinished(database.close);
    db = database.db;
    // The same database behind another object, so that a test tells the two connections apart.
    direct = new Proxy(db, {});
    clock = fixedClock(AT);
    onTestFinished(installFakeClock(clock));
    scheduled.after.mockClear();
    harness.getDirectDb.mockReset();
    harness.getDirectDb.mockResolvedValue({ ok: true, db: direct });
  }, DATABASE_TEST_TIMEOUT_MS);

  /** The context that the scheduler gives the handler, for a running run of `trigger`. */
  async function contextOf(trigger: TaskRunTrigger = 'scheduled'): Promise<TaskContext> {
    const [run] = await db
      .insert(taskRuns)
      .values({
        taskKey: 'backup',
        trigger,
        dueAt: new Date(AT),
        startedAt: new Date(AT),
        passId: PASS,
      })
      .returning({ id: taskRuns.id });
    return {
      db,
      now: AT,
      budget: { endsAt: ENDS_AT },
      passId: PASS,
      cursor: null,
      trigger,
      runId: run?.id ?? 0,
    };
  }

  const register = async () =>
    db
      .select({
        kind: backups.kind,
        status: backups.status,
        objectName: backups.objectName,
        cause: backups.failureCause,
      })
      .from(backups)
      .orderBy(asc(backups.id));
  const journal = async () =>
    db
      .select({ messageKey: journalEntries.messageKey, taskRunId: journalEntries.taskRunId })
      .from(journalEntries)
      .orderBy(asc(journalEntries.id));
  const incidentRows = async () =>
    db
      .select({ kind: incidents.kind, causeKey: incidents.causeKey, status: incidents.status })
      .from(incidents)
      .orderBy(asc(incidents.id));
  const backupRuns = async () =>
    db
      .select({ trigger: taskRuns.trigger, dueAt: taskRuns.dueAt, result: taskRuns.result })
      .from(taskRuns)
      .where(eq(taskRuns.taskKey, 'backup'))
      .orderBy(asc(taskRuns.id));

  it.each([
    { trigger: 'scheduled', kind: 'weekly', name: WEEKLY_NAME },
    { trigger: 'on_demand', kind: 'manual', name: MANUAL_NAME },
  ] as const)(
    '[TRV-50] [TRV-33] [CL-TRV-04] stores a $kind backup for a run whose trigger is $trigger, read through the direct connection, within the budget of the pass, and journals it with the run',
    async ({ trigger, kind, name }) => {
      const { runBackupTask, runBackup, storage } = await load();
      const context = await contextOf(trigger);

      await expect(runBackupTask(context)).resolves.toStrictEqual(SUCCEEDED);

      expect(
        runBackup.mock.calls.map(([used, request]) => ({ isDirect: used === direct, request })),
      ).toStrictEqual([
        {
          isDirect: true,
          request: {
            kind,
            storage,
            context: { deadline: ENDS_AT, signal: A_SIGNAL },
            taskRunId: context.runId,
            passId: PASS,
          },
        },
      ]);
      await expect(filesOf(storage)).resolves.toStrictEqual([name]);
      await expect(register()).resolves.toStrictEqual([
        { kind, status: 'done', objectName: name, cause: null },
      ]);
      await expect(journal()).resolves.toStrictEqual([
        { messageKey: 'backup_stored', taskRunId: context.runId },
      ]);
    },
  );

  it.each<{
    cause: string;
    key: string;
    script: (storage: FakeBackupStorage) => void;
    entries: readonly string[];
  }>([
    {
      cause: 'missing_key',
      key: '',
      script: () => undefined,
      entries: ['incident_opened'],
    },
    {
      cause: 'storage_unreachable',
      key: KEY_TEXT,
      script: (storage) => {
        storage.failNext('ensureContainer', UNAVAILABLE);
      },
      entries: ['service_call_failed', 'incident_opened'],
    },
    {
      cause: 'missing_token',
      key: KEY_TEXT,
      script: (storage) => {
        storage.setAccess('not_configured');
      },
      entries: ['incident_opened'],
    },
  ])(
    '[TRV-50] [CL-TRV-04] [TRV-41] ends the run as failed when the backup fails for $cause, adding nothing to what the backup recorded',
    async ({ cause, key, script, entries }) => {
      const { runBackupTask, storage } = await load(key);
      script(storage);

      await expect(runBackupTask(await contextOf())).resolves.toStrictEqual(FAILED);

      await expect(register()).resolves.toStrictEqual([
        { kind: 'weekly', status: 'failed', objectName: null, cause },
      ]);
      await expect(incidentRows()).resolves.toStrictEqual([
        { kind: 'backup_failed', causeKey: cause, status: 'open' },
      ]);
      const written = await journal();
      expect(written.map(({ messageKey }) => messageKey)).toStrictEqual(entries);
    },
  );

  it('[TRV-50] [CL-TRV-04] ends the run as succeeded when the backup is stored, though its rotation left the register in doubt', async () => {
    const { runBackupTask, storage } = await load();
    await db
      .insert(parameterOverrides)
      .values({ parameterKey: 'backups.kept', value: 1, changedAt: new Date(AT) });
    await storage.ensureContainer(CALL);
    await storage.upload(OLDER_NAME, new Uint8Array([1, 2, 3]), CALL);
    storage.keepNextDeletion();

    await expect(runBackupTask(await contextOf())).resolves.toStrictEqual(SUCCEEDED);

    await expect(filesOf(storage)).resolves.toStrictEqual([OLDER_NAME, WEEKLY_NAME]);
    await expect(incidentRows()).resolves.toStrictEqual([
      { kind: 'backup_failed', causeKey: 'verification_failed', status: 'open' },
    ]);
  });

  it('[TRV-50] ends the run as failed when no direct connection is configured, without trying a backup', async () => {
    const { runBackupTask, runBackup } = await load();
    harness.getDirectDb.mockResolvedValueOnce({
      ok: false,
      error: { kind: 'database-not-configured' },
    });

    await expect(runBackupTask(await contextOf())).resolves.toStrictEqual(FAILED);

    expect(runBackup).not.toHaveBeenCalled();
    expect({
      register: await register(),
      incidents: await incidentRows(),
      journal: await journal(),
    }).toStrictEqual({ register: [], incidents: [], journal: [] });
  });

  it('[TRV-31] [TRV-50] makes a failed weekly backup again whole in the catch-up run of a pass past the margin, which closes its incidents', async () => {
    const { storage } = await load();
    const { execute, registry } = await loadScheduler();
    const tasks = registry(1).filter(({ key }) => key === 'backup');
    storage.failNext('ensureContainer', UNAVAILABLE);

    await execute(db, tasks);
    const afterFailure = { register: await register(), incidents: await incidentRows() };
    clock.advance(MARGIN + MINUTE);
    await execute(db, tasks);

    expect(afterFailure).toStrictEqual({
      register: [
        { kind: 'weekly', status: 'failed', objectName: null, cause: 'storage_unreachable' },
      ],
      incidents: [{ kind: 'backup_failed', causeKey: 'storage_unreachable', status: 'open' }],
    });
    await expect(backupRuns()).resolves.toStrictEqual([
      { trigger: 'scheduled', dueAt: new Date(AT), result: 'failed' },
      { trigger: 'scheduled', dueAt: new Date(AT), result: 'succeeded' },
    ]);
    const attempts = await register();
    expect(attempts.map(({ status }) => status)).toStrictEqual(['failed', 'done']);
    await expect(filesOf(storage)).resolves.toStrictEqual([
      'egoscope-backup-20261207T060100Z-weekly.bin',
    ]);
    await expect(incidentRows()).resolves.toStrictEqual([
      { kind: 'backup_failed', causeKey: 'storage_unreachable', status: 'closed' },
      { kind: 'task_not_run', causeKey: 'backup', status: 'closed' },
    ]);
  });

  it('[TRV-33] [TRV-50] stores a manual backup in the pass that an on-demand run starts after the response, and refuses the run while the task is only a placeholder', async () => {
    const { storage } = await load();
    const { requestRun, registry, PRODUCTION_HANDLERS, notYetImplemented } = await loadScheduler();
    // The purge and the weekly backup of the day ran, so that the pass runs the asked run alone.
    const success = (taskKey: 'purge' | 'backup', at: number) => ({
      taskKey,
      trigger: 'scheduled' as const,
      dueAt: new Date(at),
      startedAt: new Date(at),
      finishedAt: new Date(at),
      result: 'succeeded' as const,
      passId: PASS,
    });
    await db.insert(taskRuns).values([success('purge', PURGE_AT), success('backup', AT)]);
    const placeholder = registry(1, {
      ...PRODUCTION_HANDLERS,
      backup: { run: notYetImplemented },
    });

    const refused = await requestRun(db, placeholder, 'backup');
    const passesAfterRefusal = scheduled.after.mock.calls.length;
    // Without the statistics update, never run and so due in the same pass.
    const tasks = registry(1, {
      ...PRODUCTION_HANDLERS,
      'statistics-update': { run: notYetImplemented },
    });
    const asked = await requestRun(db, tasks, 'backup');
    const task = scheduled.after.mock.calls[0]?.[0];
    await (typeof task === 'function' ? task() : task);

    expect({ refused, passesAfterRefusal, asked }).toStrictEqual({
      refused: { ok: false, error: { kind: 'inactive_task' } },
      passesAfterRefusal: 0,
      asked: { ok: true, deferred: false },
    });
    await expect(filesOf(storage)).resolves.toStrictEqual([MANUAL_NAME]);
    await expect(register()).resolves.toStrictEqual([
      { kind: 'manual', status: 'done', objectName: MANUAL_NAME, cause: null },
    ]);
    await expect(backupRuns()).resolves.toStrictEqual([
      { trigger: 'scheduled', dueAt: new Date(AT), result: 'succeeded' },
      { trigger: 'on_demand', dueAt: new Date(AT), result: 'succeeded' },
    ]);
    expect(await db.$count(taskRuns)).toBe(3);
  });
});
