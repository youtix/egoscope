import { asc } from 'drizzle-orm';
import { refresh } from 'next/cache';
import { after } from 'next/server';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { requireSession } from '@/lib/auth';
import { createTestDatabase, taskRuns } from '@/lib/db';
import { DATABASE_TEST_TIMEOUT_MS } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { runTaskNow } from './task-run-actions';

import type { RunTaskState } from './task-run-actions';
import type { Database, getDb } from '@/lib/db';

// The database of the test behind `getDb()`; the run is asked for by the real `requestRun`,
// over the registry of the app.
const harness = vi.hoisted(() => ({ getDb: vi.fn<typeof getDb>() }));
vi.mock(import('@/lib/auth'), async (importOriginal) => ({
  ...(await importOriginal()),
  requireSession: vi.fn(),
}));
vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDb: harness.getDb,
}));
vi.mock(import('next/cache'), async (importOriginal) => ({
  ...(await importOriginal()),
  refresh: vi.fn(),
}));
// What Next.js runs once the response is sent is a whole pass, which no test here starts.
vi.mock(import('next/server'), async (importOriginal) => ({
  ...(await importOriginal()),
  after: vi.fn(),
}));

type RunValues = typeof taskRuns.$inferInsert;

const MINUTE = 60_000;
// Wednesday 25 November 2026, 11:00 in Paris.
const AT = toEpochMs(Date.UTC(2026, 10, 25, 10));
const PASS = '00000000-0000-4000-8000-000000000001';
const SESSION = { id: 4, device: 'Phone', openedAt: AT, passwordStatus: 'chosen' } as const;
const UPDATE_REQUESTED =
  'Schedule and statistics update: run requested. It starts now, or as soon as the work in progress ends. Open this screen again to see its result.';
const UPDATE_WAITS =
  'Schedule and statistics update is already running: your run starts when that one ends.';
const CHOOSE = 'Choose one of the tasks of the list.';
const NOT_IN_THE_LIST: RunTaskState = {
  status: 'failed',
  message: CHOOSE,
  fieldErrors: { task: [CHOOSE] },
};
const UNAVAILABLE: RunTaskState = {
  status: 'failed',
  message: 'The app cannot start a task right now: try again in a few minutes.',
  fieldErrors: {},
};

/** A scheduled run of `taskKey` that started a minute ago and has no result yet. */
const running = (taskKey: RunValues['taskKey'], values: Partial<RunValues> = {}): RunValues => ({
  taskKey,
  trigger: 'scheduled',
  dueAt: new Date(AT - 2 * MINUTE),
  startedAt: new Date(AT - MINUTE),
  progressAt: new Date(AT - MINUTE),
  passId: PASS,
  ...values,
});

/** The answer of "Run now" sent with the task `key`, or with no field at all. */
async function runNow(key?: string): Promise<RunTaskState> {
  const formData = new FormData();
  if (key !== undefined) {
    formData.set('task', key);
  }
  return await runTaskNow({ status: 'idle' }, formData);
}

describe('runTaskNow', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  /** Every run on record, the oldest first. */
  const runs = async () => db.select().from(taskRuns).orderBy(asc(taskRuns.id));

  /** Expects that no run was asked: no row, no pass after the response, no screen read again. */
  async function expectNoRunAsked(): Promise<void> {
    expect(await runs()).toStrictEqual([]);
    expect(after).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  }

  beforeEach(async () => {
    vi.resetAllMocks();
    onTestFinished(installFakeClock(fixedClock(AT)));
    const database = await createTestDatabase();
    onTestFinished(database.close);
    db = database.db;
    harness.getDb.mockResolvedValue({ ok: true, db });
    vi.mocked(requireSession).mockResolvedValue({ ok: true, value: SESSION });
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[TRV-33] [IHM-70] records one on-demand run of the task chosen, beside its scheduled run, which stays as it was', async () => {
    const scheduled = running('statistics-update', {
      finishedAt: new Date(AT),
      result: 'succeeded',
    });
    await db.insert(taskRuns).values(scheduled);
    const [before] = await runs();

    await expect(runNow('statistics-update')).resolves.toStrictEqual({
      status: 'succeeded',
      message: UPDATE_REQUESTED,
    });

    const asked: unknown = expect.objectContaining({
      taskKey: 'statistics-update',
      trigger: 'on_demand',
      dueAt: new Date(AT),
      startedAt: null,
      result: null,
    });
    expect(await runs()).toStrictEqual([before, asked]);
    expect(requireSession).toHaveBeenCalledExactlyOnceWith('/status');
    expect(after).toHaveBeenCalledOnce();
    expect(refresh).toHaveBeenCalledOnce();
  });

  it.each([
    ['a scheduled run of the task works', {}],
    ['a scheduled statistics update waits for its source', { progressAt: null }],
  ])(
    '[CA-TRV-08] [TRV-28] while %s, says that the run asked waits, and a second press adds none',
    async (_case, values) => {
      await db.insert(taskRuns).values(running('statistics-update', values));

      const answers = [await runNow('statistics-update'), await runNow('statistics-update')];

      const waits: RunTaskState = { status: 'succeeded', message: UPDATE_WAITS };
      expect(answers).toStrictEqual([waits, waits]);
      const recorded = await runs();
      expect(
        recorded.map(({ trigger, startedAt, result }) => ({ trigger, startedAt, result })),
      ).toStrictEqual([
        { trigger: 'scheduled', startedAt: new Date(AT - MINUTE), result: null },
        { trigger: 'on_demand', startedAt: null, result: null },
      ]);
    },
  );

  it('[TRV-33] says that the run is requested, not that it waits, while another task runs', async () => {
    await db.insert(taskRuns).values(running('purge'));

    await expect(runNow('statistics-update')).resolves.toStrictEqual({
      status: 'succeeded',
      message: UPDATE_REQUESTED,
    });
  });

  it.each([
    [
      'without a session, to the login page that returns to the app status',
      { kind: 'log-in', redirect: '/log-in?next=%2Fstatus', ended: null },
    ],
    [
      'with the initial password, to the choice of a password',
      { kind: 'choose-password', redirect: '/choose-password' },
    ],
  ] as const)(
    '[TRV-58] sends the device %s, before it reads the form or the database',
    async (_case, error) => {
      vi.mocked(requireSession).mockResolvedValue({ ok: false, error });
      const digest = `NEXT_REDIRECT;replace;${error.redirect};307;`;

      await expect(runNow('statistics-update')).rejects.toMatchObject({ digest });
      await expect(runNow('no-such-task')).rejects.toMatchObject({ digest });

      expect(harness.getDb).not.toHaveBeenCalled();
      await expectNoRunAsked();
    },
  );

  it('[TRV-58] [TRV-64] answers one fixed sentence, without a word of the cause, when the configuration keeps the session from being checked', async () => {
    vi.mocked(requireSession).mockResolvedValue({
      ok: false,
      error: { kind: 'invalid-server-env', variables: ['DATABASE_URL', 'CRON_SECRET'] },
    });

    await expect(runNow('statistics-update')).resolves.toStrictEqual(UNAVAILABLE);

    expect(harness.getDb).not.toHaveBeenCalled();
    await expectNoRunAsked();
  });

  it.each([
    ['no task', undefined],
    ['the empty first choice', ''],
    ['a key that is no task', 'no-such-task'],
    ['the name of a property of every object', 'constructor'],
    ['a task that is not active in Lot 1', 'news-collection'],
  ])(
    '[TRV-33] refuses %s beside the field, before the database is asked for',
    async (_case, key) => {
      await expect(runNow(key)).resolves.toStrictEqual(NOT_IN_THE_LIST);

      expect(harness.getDb).not.toHaveBeenCalled();
      await expectNoRunAsked();
    },
  );

  it('[TRV-64] answers the same fixed sentence without a database', async () => {
    harness.getDb.mockResolvedValue({ ok: false, error: { kind: 'database-not-configured' } });

    await expect(runNow('statistics-update')).resolves.toStrictEqual(UNAVAILABLE);

    await expectNoRunAsked();
  });
});
