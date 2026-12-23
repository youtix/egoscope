import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  createTestDatabase,
  eventTypes,
  eventTypeStatusChanges,
  getDb,
  journalEntries,
  recalculationJobs,
} from '@/lib/db';
import { requestRun } from '@/lib/scheduler';
import { registry } from '@/lib/tasks';
import { DATABASE_TEST_TIMEOUT_MS, insertEventType } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { withdrawTypeAction } from './withdrawal-actions';

import type { Database } from '@/lib/db';
import type { RunRequest } from '@/lib/scheduler';

const { requireSession, refresh, steps } = vi.hoisted(() => ({
  requireSession: vi.fn(),
  refresh: vi.fn(),
  // The order of the commit of the withdrawal and of the request of its run.
  steps: [] as string[],
}));
// The database that the run request reads is the served one; one test finds none.
vi.mock(import('@/lib/db'), async (importOriginal) => {
  const original = await importOriginal();
  return { ...original, getDb: vi.fn(original.getDb) };
});
vi.mock(import('@/lib/auth'), async (importOriginal) => ({
  ...(await importOriginal()),
  requireSession,
}));
vi.mock(import('next/cache'), async (importOriginal) => ({
  ...(await importOriginal()),
  refresh,
}));
vi.mock(import('@/lib/scheduler'), async (importOriginal) => ({
  ...(await importOriginal()),
  requestRun: vi.fn<typeof requestRun>(),
}));

/** What `redirect()` throws in these tests: the address it sends the device to. */
class Redirected extends Error {
  readonly to: string;

  constructor(to: string) {
    super(`Redirected to ${to}`);
    this.to = to;
  }
}

vi.mock(import('next/navigation'), async (importOriginal) => ({
  ...(await importOriginal()),
  redirect: (to: string) => {
    throw new Redirected(to);
  },
}));

// The key under which `@/lib/db` keeps the process database, which `transaction()` opens:
// each test puts its own database there, and Vitest takes it away before the next test.
const OPENED_DATABASES = Symbol.for('egoscope.db.opened-databases');
// Wednesday 25 November 2026, 10:30 Paris time.
const AT = toEpochMs(Date.UTC(2026, 10, 25, 9, 30));
const SESSION = {
  ok: true,
  value: { id: 4, device: 'Phone', openedAt: AT, passwordStatus: 'chosen' },
} as const;
const TYPE_ID = 'courtside-quarrel';
const LOGIN = '/login?next=%2Ftypes%2Fcourtside-quarrel';
const WITHDRAWN = { status: 'succeeded', message: 'Type withdrawn' } as const;
const REASON = 'Covered by the media storm.';
// The default of `events.maxDescriptionLength` (DSN-20).
const MAX_LENGTH = 200;
const RUN_ASKED: RunRequest = { ok: true, deferred: false };

/**
 * A database of the test's own at a fixed instant, which `transaction()` of `@/lib/db`
 * opens as the process database, so that the action runs in a real transaction; each
 * transaction that commits is marked in `steps`.
 */
async function servedDatabase(): Promise<Database> {
  onTestFinished(installFakeClock(fixedClock(AT)));
  const database = await createTestDatabase();
  onTestFinished(database.close);
  const { db } = database;
  const begin = db.transaction.bind(db);
  vi.spyOn(db, 'transaction').mockImplementation(async (work, config) => {
    const result = await begin(work, config);
    steps.push('committed');
    return result;
  });
  vi.stubGlobal(OPENED_DATABASES, new Map([['pglite', Promise.resolve({ db })]]));
  return db;
}

/** A validated research type, its version 1 in force (TAX-20). */
async function validated(db: Database) {
  return insertEventType(db, { id: TYPE_ID, name: 'Courtside quarrel' });
}

/** A withdrawal form with `reason`, or none. */
function withdrawalForm(reason?: string): FormData {
  const formData = new FormData();
  if (reason !== undefined) {
    formData.append('reason', reason);
  }
  return formData;
}

/** Everything that a withdrawal writes: the type's row, its transitions, the journal and the recalculations. */
async function traces(db: Database) {
  return {
    type: await db
      .select({
        status: eventTypes.status,
        version: eventTypes.rowVersion,
        kind: eventTypes.withdrawalReasonKind,
        reason: eventTypes.withdrawalReason,
      })
      .from(eventTypes)
      .where(eq(eventTypes.id, TYPE_ID)),
    transitions: await db
      .select({ from: eventTypeStatusChanges.fromStatus, to: eventTypeStatusChanges.toStatus })
      .from(eventTypeStatusChanges)
      .where(eq(eventTypeStatusChanges.eventTypeId, TYPE_ID))
      .orderBy(asc(eventTypeStatusChanges.id)),
    journal: await db
      .select({ key: journalEntries.messageKey })
      .from(journalEntries)
      .where(eq(journalEntries.eventTypeId, TYPE_ID))
      .orderBy(asc(journalEntries.id)),
    recalculations: await db
      .select({ cause: recalculationJobs.cause })
      .from(recalculationJobs)
      .orderBy(asc(recalculationJobs.id)),
  };
}

/** The calls of `requestRun`: whether each named the served database, and the tasks and task it named. */
function runRequests(db: Database) {
  return vi
    .mocked(requestRun)
    .mock.calls.map(([database, tasks, task]) => ({ served: database === db, tasks, task }));
}

describe('withdrawTypeAction', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  beforeEach(() => {
    requireSession.mockReset();
    requireSession.mockResolvedValue(SESSION);
    refresh.mockReset();
    steps.length = 0;
    vi.mocked(requestRun).mockReset();
    vi.mocked(requestRun).mockImplementation(async () => {
      steps.push('run requested');
      await Promise.resolve();
      return RUN_ASKED;
    });
  });

  it('[TAX-10] [TAX-31] [CL-TAX-11] withdraws a validated type with the trimmed reason typed, a transition, a journal entry and a full recalculation, then refreshes the page', async () => {
    const db = await servedDatabase();
    const type = await validated(db);

    const state = await withdrawTypeAction(
      { typeId: TYPE_ID, expectedVersion: type.rowVersion },
      withdrawalForm(`  ${REASON}  `),
    );

    expect(state).toStrictEqual(WITHDRAWN);
    expect(requireSession).toHaveBeenCalledExactlyOnceWith('/types/courtside-quarrel');
    expect(refresh).toHaveBeenCalledOnce();
    await expect(traces(db)).resolves.toStrictEqual({
      type: [
        { status: 'withdrawn', version: type.rowVersion + 1, kind: 'entered', reason: REASON },
      ],
      transitions: [{ from: 'validated', to: 'withdrawn' }],
      journal: [{ key: 'type_withdrawn' }],
      recalculations: [{ cause: 'taxonomy_changed' }],
    });
  });

  it('[CL-SEN-16] asks the recalculation to run once the withdrawal committed, and only then, on the served database', async () => {
    const db = await servedDatabase();
    const type = await validated(db);

    await withdrawTypeAction(
      { typeId: TYPE_ID, expectedVersion: type.rowVersion },
      withdrawalForm(REASON),
    );

    expect(steps).toStrictEqual(['committed', 'run requested']);
    expect(runRequests(db)).toStrictEqual([
      { served: true, tasks: registry(), task: 'recalculation' },
    ]);
  });

  it.each<[string, RunRequest]>([
    ['deferred behind a running one', { ok: true, deferred: true }],
    ['refused for a task that is not active', { ok: false, error: { kind: 'inactive_task' } }],
  ])('[CL-SEN-16] shows the same answer when the run is %s', async (_case, answer) => {
    const db = await servedDatabase();
    const type = await validated(db);
    vi.mocked(requestRun).mockResolvedValue(answer);

    await expect(
      withdrawTypeAction(
        { typeId: TYPE_ID, expectedVersion: type.rowVersion },
        withdrawalForm(REASON),
      ),
    ).resolves.toStrictEqual(WITHDRAWN);
    expect(requestRun).toHaveBeenCalledOnce();
  });

  it.each([
    ['no reason', undefined, 'Type the reason for the withdrawal.'],
    ['a blank reason', ' '.repeat(3), 'Type the reason for the withdrawal.'],
    [
      'a reason with a quotation mark',
      'Covered by "media storm".',
      'The reason for the withdrawal contains a quotation mark ("): remove it.',
    ],
    [
      'a reason longer than the maximum',
      'x'.repeat(MAX_LENGTH + 1),
      'The reason for the withdrawal has 201 characters, more than the maximum of 200: shorten it.',
    ],
  ])(
    '[TAX-31] [CL-TAX-11] refuses %s on its field, rolls everything back and asks for no run',
    async (_case, reason, message) => {
      const db = await servedDatabase();
      const type = await validated(db);
      const before = await traces(db);

      const state = await withdrawTypeAction(
        { typeId: TYPE_ID, expectedVersion: type.rowVersion },
        withdrawalForm(reason),
      );

      expect(state).toStrictEqual({
        status: 'failed',
        message,
        fieldErrors: { reason: [message] },
      });
      expect(refresh).not.toHaveBeenCalled();
      expect(requestRun).toHaveBeenCalledTimes(0);
      await expect(traces(db)).resolves.toStrictEqual(before);
    },
  );

  it('[CL-SEN-16] [CL-IHM-18] refuses a stale version, even with a reason it would refuse, shows the type as it now stands and asks for no run', async () => {
    const db = await servedDatabase();
    const type = await validated(db);
    const before = await traces(db);

    const state = await withdrawTypeAction(
      { typeId: TYPE_ID, expectedVersion: type.rowVersion + 1 },
      withdrawalForm(''),
    );

    expect(state).toStrictEqual({
      status: 'changed_elsewhere',
      message:
        'This changed on another device or in a scheduled task. Your input is kept below: compare it with the current version, then save again.',
      current: {
        version: type.rowVersion,
        facts: [
          ['Status', 'Validated'],
          ['Name', 'Courtside quarrel'],
          ['Definition', 'Wide coverage of one player by the press in a short time.'],
          ['Inclusion criteria', 'Three outlets or more write about the player within two days.'],
          ['Exclusion criteria', 'The routine coverage of a game.'],
          ['Dating rule', 'The day of the first article.'],
          ['Known in advance', 'No'],
          ['Coverage threshold, outlets', 'None'],
          ['Coverage threshold, days', 'None'],
          ['Example', 'A player leads every sports page for two days.'],
          ['Documentation difficulty', 'Medium'],
          ['Caution notes', 'None'],
          ['Intimate subject', 'No'],
          ['Criterion switched off', 'None'],
        ],
      },
    });
    expect(requestRun).toHaveBeenCalledTimes(0);
    await expect(traces(db)).resolves.toStrictEqual(before);
  });

  it('[TAX-10] [CL-IHM-18] refuses a type that is no longer validated, with its status, and changes nothing', async () => {
    const db = await servedDatabase();
    const type = await insertEventType(db, {
      id: TYPE_ID,
      name: 'Courtside quarrel',
      status: 'proposed',
    });
    const before = await traces(db);

    await expect(
      withdrawTypeAction(
        { typeId: TYPE_ID, expectedVersion: type.rowVersion },
        withdrawalForm(REASON),
      ),
    ).resolves.toStrictEqual({
      status: 'failed',
      message:
        'This type is no longer validated (its status is now Proposed): reload the screen to see it.',
      fieldErrors: {},
    });
    expect(requestRun).toHaveBeenCalledTimes(0);
    await expect(traces(db)).resolves.toStrictEqual(before);
  });

  it('[CL-SEN-16] [CL-IHM-19] refuses a type that no longer exists and asks for no run', async () => {
    await servedDatabase();

    await expect(
      withdrawTypeAction({ typeId: TYPE_ID, expectedVersion: 1 }, withdrawalForm(REASON)),
    ).resolves.toStrictEqual({
      status: 'failed',
      message: 'This item no longer exists',
      fieldErrors: {},
    });
    expect(requestRun).toHaveBeenCalledTimes(0);
  });

  it('[CL-SEN-16] keeps the committed withdrawal and asks for no run when the database cannot be read again', async () => {
    const db = await servedDatabase();
    const type = await validated(db);
    vi.mocked(getDb).mockResolvedValueOnce({
      ok: false,
      error: { kind: 'database-not-configured' },
    });

    await expect(
      withdrawTypeAction(
        { typeId: TYPE_ID, expectedVersion: type.rowVersion },
        withdrawalForm(REASON),
      ),
    ).resolves.toStrictEqual(WITHDRAWN);
    expect(requestRun).toHaveBeenCalledTimes(0);
    await expect(
      db.select({ status: eventTypes.status }).from(eventTypes).where(eq(eventTypes.id, TYPE_ID)),
    ).resolves.toStrictEqual([{ status: 'withdrawn' }]);
  });

  it('[CL-SEN-16] [TRV-58] sends a device without a session to the login page, changes nothing and asks for no run', async () => {
    const db = await servedDatabase();
    const type = await validated(db);
    const before = await traces(db);
    requireSession.mockResolvedValue({
      ok: false,
      error: { kind: 'choose-password', redirect: LOGIN },
    });

    await expect(
      withdrawTypeAction(
        { typeId: TYPE_ID, expectedVersion: type.rowVersion },
        withdrawalForm(REASON),
      ),
    ).rejects.toStrictEqual(new Redirected(LOGIN));
    expect(requestRun).toHaveBeenCalledTimes(0);
    expect(steps).toStrictEqual([]);
    await expect(traces(db)).resolves.toStrictEqual(before);
  });
});
