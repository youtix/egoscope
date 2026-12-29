import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  caseManualDecisions,
  caseReviewFlags,
  cases,
  createTestDatabase,
  getDb,
  journalEntries,
  recalculationJobs,
  serveTestDatabase,
} from '@/lib/db';
import { requestRun } from '@/lib/scheduler';
import { getCase, processRecalculationJobs, requestFullRecalculation } from '@/lib/sensitivity';
import { registry } from '@/lib/tasks';
import { applySeed, DATABASE_TEST_TIMEOUT_MS } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';
import { todoList } from '@/lib/todo';
import { wakeAt } from '@/lib/wake-plan';

import { decideCase, keepFlaggedCase } from './case-block-actions';

import type { CaseDecisionTarget } from './case-block-actions';
import type { DecisionKind } from './case-decision-fields';
import type { Database } from '@/lib/db';
import type { RunRequest } from '@/lib/scheduler';
import type { StatsSourceAccess } from '@/lib/stats-source';

const { requireSession, refresh, steps } = vi.hoisted(() => ({
  requireSession: vi.fn(),
  refresh: vi.fn(),
  // The order of the commit of a decision, of the request of its run and of the refresh.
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
// A real pass cannot run here: the run request is recorded, and the test runs the jobs.
vi.mock(import('@/lib/scheduler'), async (importOriginal) => ({
  ...(await importOriginal()),
  requestRun: vi.fn<typeof requestRun>(),
}));
// The real wake, the last step of a decision's transaction, which one test makes fail.
vi.mock(import('@/lib/wake-plan'), async (importOriginal) => {
  const original = await importOriginal();
  return { ...original, wakeAt: vi.fn(original.wakeAt) };
});
// Every call to the statistics source goes to the shared fake: a recalculation checks that the
// source is configured, and reads nothing from it.
vi.mock(import('@/lib/stats-source'), async (importOriginal) => {
  const original = await importOriginal();
  const access = (): StatsSourceAccess => ({ ok: true, source: original.fakeStatsSource() });
  return { ...original, statsSource: vi.fn(access) };
});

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

// Friday 20 November 2026, 09:00 Paris time.
const AT = toEpochMs(Date.UTC(2026, 10, 20, 8));
// A budget an hour past the clock, which lets each call run its whole job.
const BUDGET_END = toEpochMs(AT + 3_600_000);
// The most calls that a recalculation of one player and one type may take before it is done.
const MOST_CALLS = 10;
const SESSION = {
  ok: true,
  value: { id: 4, device: 'Phone', openedAt: AT, passwordStatus: 'chosen' },
} as const;
const INSTANCE = '188785e9f1';
const OWN_CASES = 'own-player-with-cases';
const OTHER_FACTOR = 'other_confounding_factor';
const COMMENT = 'A family matter that week.';
// The default of `events.maxDescriptionLength` (DSN-20).
const MAX_LENGTH = 200;
// The step of a run request. No assertion compares the calls of the mock whole: they hold the
// database, which a failure would print until the worker runs out of memory.
const RUN_REQUESTED = 'run requested';
const RUN_ASKED: RunRequest = { ok: true, deferred: false };
const RECORDED = 'your decision is recorded, and his profile is calculated again.';
const EXCLUDED = { status: 'succeeded', message: `Case excluded: ${RECORDED}` } as const;
const REINSTATED = { status: 'succeeded', message: `Case reinstated: ${RECORDED}` } as const;
const GONE = { status: 'failed', message: 'This item no longer exists', fieldErrors: {} } as const;
const UNAVAILABLE = {
  status: 'failed',
  message: 'The app cannot save this decision right now: try again in a few minutes.',
  fieldErrors: {},
} as const;
const REASON_MISSING = 'Choose a reason for the decision from the list.';
const CHANGED_MESSAGE =
  'This changed on another device or in a scheduled task. Your input is kept below: compare it with the current version, then save again.';

/** `value`, which the test expects to be there. */
function present<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) {
    throw new Error('Expected a value.');
  }
  return value;
}

/**
 * A database of the test's own at a fixed instant, served as the process database, with the
 * paused player of five valid cases, and the first of them; each transaction that commits
 * from then on is marked in `steps`.
 */
async function servedCase(): Promise<Readonly<{ db: Database; row: typeof cases.$inferSelect }>> {
  onTestFinished(installFakeClock(fixedClock(AT)));
  const database = await createTestDatabase();
  onTestFinished(database.close);
  onTestFinished(serveTestDatabase(database));
  const { db } = database;
  const seeded = await applySeed(db, { scenarios: [OWN_CASES], instance: INSTANCE });
  expect(seeded.ok).toBe(true);
  const [row] = await db.select().from(cases).orderBy(asc(cases.id));
  const begin = db.transaction.bind(db);
  vi.spyOn(db, 'transaction').mockImplementation(async (work, config) => {
    const result = await begin(work, config);
    steps.push('committed');
    return result;
  });
  return { db, row: present(row) };
}

/** What a form of case `caseId` sends to take the decision `kind` at version `expectedVersion`. */
const targetOf = (
  kind: DecisionKind,
  caseId: number,
  expectedVersion: number,
): CaseDecisionTarget => ({ caseId, kind, expectedVersion });

/** The form of a decision, with `reason` and `comment`, each absent when not given. */
function formOf(fields: Readonly<{ reason?: string; comment?: string }>): FormData {
  const formData = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    formData.append(name, value);
  }
  return formData;
}

/** Excludes the case of `row`, at its version, for a playing time out of the ordinary. */
const excludeForPlayingTime = async (row: typeof cases.$inferSelect) =>
  decideCase(targetOf('exclude', row.id, row.rowVersion), formOf({ reason: 'playing_time' }));

/** Everything that a decision on case `caseId` writes: its version, decision, journal entry and job. */
async function traces(db: Database, caseId: number) {
  return {
    version: await db.select({ version: cases.rowVersion }).from(cases).where(eq(cases.id, caseId)),
    decisions: await db.select().from(caseManualDecisions).orderBy(asc(caseManualDecisions.id)),
    journal: await db
      .select({ key: journalEntries.messageKey })
      .from(journalEntries)
      .where(eq(journalEntries.caseId, caseId))
      .orderBy(asc(journalEntries.id)),
    jobs: await db
      .select({ cause: recalculationJobs.cause, scope: recalculationJobs.scope })
      .from(recalculationJobs)
      .orderBy(asc(recalculationJobs.id)),
  };
}

/** Runs the recalculation jobs until none is left, as the scheduled task does. */
async function drainJobs(db: Database): Promise<void> {
  for (let call = 0; call < MOST_CALLS; call += 1) {
    const progress = await processRecalculationJobs({ db, budget: { endsAt: BUDGET_END } }, []);
    expect(progress.ok).toBe(true);
    if (progress.ok && progress.value.kind === 'done') {
      return;
    }
  }
  throw new Error(`The recalculation was not done after ${String(MOST_CALLS)} calls.`);
}

/** The flags that the "cases to review" section of the to-do list holds. */
async function flagsToDo(db: Database): Promise<readonly number[]> {
  const { sections } = await todoList(db);
  return sections.flatMap(({ items }) =>
    items.filter((item) => 'flagId' in item).map(({ flagId }) => flagId),
  );
}

/** Raises the flag "first game with a new team" on `row`, and gives its identifier (SEN-16). */
async function raiseFlag(db: Database, row: typeof cases.$inferSelect): Promise<number> {
  const [flag] = await db
    .insert(caseReviewFlags)
    .values({
      caseId: row.id,
      flag: 'first_game_with_new_team',
      measuredGameId: present(row.measuredGameId),
      raisedAt: new Date(AT),
    })
    .returning({ id: caseReviewFlags.id });
  return present(flag).id;
}

describe('the actions of the case', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  beforeEach(() => {
    steps.length = 0;
    requireSession.mockReset().mockResolvedValue(SESSION);
    refresh.mockReset().mockImplementation(() => {
      steps.push('refreshed');
    });
    vi.mocked(requestRun)
      .mockReset()
      .mockImplementation(async () => {
        steps.push(RUN_REQUESTED);
        await Promise.resolve();
        return RUN_ASKED;
      });
  });

  describe('decideCase', () => {
    it('[CA-SEN-10] [SEN-17] refuses an exclusion without a reason, writing and running nothing', async () => {
      const { db, row } = await servedCase();
      const before = await traces(db, row.id);

      await expect(
        decideCase(targetOf('exclude', row.id, row.rowVersion), formOf({ comment: COMMENT })),
      ).resolves.toStrictEqual({
        status: 'failed',
        message: REASON_MISSING,
        fieldErrors: { reason: [REASON_MISSING] },
      });
      await expect(traces(db, row.id)).resolves.toStrictEqual(before);
      expect(steps).not.toContain(RUN_REQUESTED);
    });

    it('[CA-SEN-10] [SEN-17] excludes a case for another confounding factor with its comment, traces the decision, and keeps the case excluded through a full recalculation', async () => {
      const { db, row } = await servedCase();
      const decision = {
        decidedAt: AT,
        kind: 'exclude',
        exclusionReason: OTHER_FACTOR,
        reinstatementReason: null,
        comment: COMMENT,
        previousStatus: 'measured',
        measuredGameId: row.measuredGameId,
      };
      const excluded = { status: 'excluded', decisions: [decision] };

      await expect(
        decideCase(
          targetOf('exclude', row.id, row.rowVersion),
          formOf({ reason: OTHER_FACTOR, comment: COMMENT }),
        ),
      ).resolves.toStrictEqual(EXCLUDED);
      await drainJobs(db);
      await expect(getCase(db, row.id)).resolves.toMatchObject(excluded);

      await db.transaction(async (tx) => requestFullRecalculation(tx, 'recalculation'));
      await drainJobs(db);

      await expect(getCase(db, row.id)).resolves.toMatchObject(excluded);
    });

    it('[IHM-25] [CL-SEN-16] asks the recalculation to run once the decision has committed, then renders the page again', async () => {
      const { db, row } = await servedCase();

      await expect(excludeForPlayingTime(row)).resolves.toStrictEqual(EXCLUDED);

      expect(steps).toStrictEqual(['committed', RUN_REQUESTED, 'refreshed']);
      const [from, tasks, key] = present(vi.mocked(requestRun).mock.calls[0]);
      expect([from === db, tasks, key]).toStrictEqual([true, registry(), 'recalculation']);
      await expect(traces(db, row.id)).resolves.toMatchObject({
        version: [{ version: row.rowVersion + 1 }],
        decisions: [{ kind: 'exclude', exclusionReason: 'playing_time', comment: null }],
        journal: [{ key: 'case_excluded' }],
        jobs: [{ cause: 'manual_decision', scope: 'event_or_case_change' }],
      });
    });

    it.each<[string, RunRequest]>([
      ['is inactive', { ok: false, error: { kind: 'inactive_task' } }],
      ['is deferred', { ok: true, deferred: true }],
    ])('[CL-SEN-16] keeps the decision when the run %s', async (_name, answer) => {
      const { db, row } = await servedCase();
      vi.mocked(requestRun).mockResolvedValue(answer);

      await expect(excludeForPlayingTime(row)).resolves.toStrictEqual(EXCLUDED);

      const { decisions, jobs } = await traces(db, row.id);
      expect([decisions.length, jobs.length]).toStrictEqual([1, 1]);
      expect(refresh).toHaveBeenCalledOnce();
    });

    it('[SEN-17] reinstates a case excluded just before, even before the recalculation has run', async () => {
      const { db, row } = await servedCase();
      await excludeForPlayingTime(row);

      await expect(
        decideCase(
          targetOf('reinstate', row.id, row.rowVersion + 1),
          formOf({ reason: 'incorrect_context_indication', comment: '' }),
        ),
      ).resolves.toStrictEqual(REINSTATED);

      const { decisions } = await traces(db, row.id);
      expect(decisions).toMatchObject([
        { kind: 'exclude', previousStatus: 'measured' },
        {
          kind: 'reinstate',
          reinstatementReason: 'incorrect_context_indication',
          previousStatus: 'excluded',
        },
      ]);
    });

    it.each([
      [
        'without the comment that its reason requires',
        { reason: OTHER_FACTOR, comment: ' '.repeat(3) },
        { comment: ['Write a comment: this reason requires one.'] },
      ],
      [
        'with a comment too long and holding a quotation mark',
        { reason: 'playing_time', comment: `"${'a'.repeat(MAX_LENGTH)}` },
        {
          comment: [
            'The comment of the decision has 201 characters, more than the maximum of 200: shorten it.',
            'The comment of the decision contains a quotation mark ("): remove it.',
          ],
        },
      ],
      [
        'for a reason outside the closed list',
        { reason: 'poor_performance', comment: COMMENT },
        { reason: [REASON_MISSING] },
      ],
    ])(
      '[SEN-17] refuses an exclusion %s on its field, writing and running nothing',
      async (_name, fields, fieldErrors) => {
        const { db, row } = await servedCase();
        const before = await traces(db, row.id);

        await expect(
          decideCase(targetOf('exclude', row.id, row.rowVersion), formOf(fields)),
        ).resolves.toStrictEqual({
          status: 'failed',
          message: Object.values(fieldErrors).flat().join(' '),
          fieldErrors,
        });

        await expect(traces(db, row.id)).resolves.toStrictEqual(before);
        expect(steps).not.toContain(RUN_REQUESTED);
        expect(refresh).not.toHaveBeenCalled();
      },
    );

    it('[CL-IHM-18] [CL-IHM-34] answers a stale form, one without a reason too, with the case as it now stands, before any remark on its reason and comment, and runs nothing', async () => {
      const { db, row } = await servedCase();
      const reason = 'criterion_unsuited_to_case';
      // The other device excluded the case, then reinstated it: it is measured again.
      await excludeForPlayingTime(row);
      await decideCase(
        targetOf('reinstate', row.id, row.rowVersion + 1),
        formOf({ reason, comment: 'He started that game.' }),
      );
      const before = await traces(db, row.id);
      steps.length = 0;
      refresh.mockClear();
      const invalid = { reason: 'no_such_reason', comment: 'a'.repeat(MAX_LENGTH + 1) };

      for (const fields of [invalid, {}]) {
        await expect(
          decideCase(targetOf('exclude', row.id, row.rowVersion), formOf(fields)),
        ).resolves.toStrictEqual({
          status: 'changed_elsewhere',
          message: CHANGED_MESSAGE,
          current: {
            version: row.rowVersion + 2,
            facts: [
              ['Status', 'Measured'],
              ['Manual decision', 'Reinstate'],
              ['Reason', 'Criterion unsuited to this case'],
              ['Comment', 'He started that game.'],
            ],
          },
        });
      }

      await expect(traces(db, row.id)).resolves.toStrictEqual(before);
      expect(steps).not.toContain(RUN_REQUESTED);
      expect(refresh).not.toHaveBeenCalled();
    });

    it('[CL-IHM-18] shows the status that the latest decision leaves, not the stored one that waits for the recalculation', async () => {
      const { row } = await servedCase();
      await excludeForPlayingTime(row);

      await expect(
        decideCase(
          targetOf('reinstate', row.id, row.rowVersion),
          formOf({ reason: 'incorrect_context_indication' }),
        ),
      ).resolves.toMatchObject({
        status: 'changed_elsewhere',
        current: {
          facts: [
            ['Status', 'Excluded (doubtful case)'],
            ['Manual decision', 'Exclude'],
            ['Reason', 'Playing time'],
          ],
        },
      });
    });

    it('[CL-IHM-18] [CL-SEN-12] shows no decision taken on another game than the one the case now measures', async () => {
      const { db, row } = await servedCase();
      const others = await db.select({ gameId: cases.measuredGameId }).from(cases);
      const otherGame = present(others.find(({ gameId }) => gameId !== row.measuredGameId));
      await db.insert(caseManualDecisions).values({
        caseId: row.id,
        kind: 'exclude',
        exclusionReason: 'playing_time',
        decidedAt: new Date(AT),
        previousStatus: 'measured',
        measuredGameId: present(otherGame.gameId),
      });

      await expect(
        excludeForPlayingTime({ ...row, rowVersion: row.rowVersion - 1 }),
      ).resolves.toMatchObject({
        status: 'changed_elsewhere',
        current: { version: row.rowVersion, facts: [['Status', 'Measured']] },
      });
    });

    it('[SEN-17] [CL-IHM-34] refuses a decision that the status of the case does not allow, whatever its version and its reason', async () => {
      const { db, row } = await servedCase();
      const before = await traces(db, row.id);

      await expect(
        decideCase(
          targetOf('reinstate', row.id, row.rowVersion - 1),
          formOf({ reason: 'playing_time' }),
        ),
      ).resolves.toStrictEqual({
        status: 'failed',
        message:
          'The status of this case is now "Measured", which does not allow this decision: reload the screen to see it.',
        fieldErrors: {},
      });

      await expect(traces(db, row.id)).resolves.toStrictEqual(before);
      expect(steps).not.toContain(RUN_REQUESTED);
    });

    it('[CL-IHM-19] says that a case erased meanwhile no longer exists', async () => {
      await servedCase();

      await expect(
        decideCase(targetOf('exclude', 999_999, 1), formOf({ reason: 'playing_time' })),
      ).resolves.toStrictEqual(GONE);
      expect(steps).not.toContain(RUN_REQUESTED);
    });

    it.each<[string, Readonly<Record<string, unknown>>]>([
      ['names no case', { caseId: 0 }],
      ['names a case past the largest identifier', { caseId: 2_147_483_648 }],
      ['asks another decision', { kind: 'erase' }],
      ['holds no version', { expectedVersion: 'latest' }],
    ])('[TRV-58] refuses a target that %s before it reads anything', async (_name, wrong) => {
      const target = { ...targetOf('exclude', 1, 1), ...wrong };

      await expect(decideCase(target, formOf({ reason: 'playing_time' }))).resolves.toStrictEqual(
        GONE,
      );
      expect(requireSession).not.toHaveBeenCalled();
      expect(steps).not.toContain(RUN_REQUESTED);
    });

    it('[TRV-58] sends a device without a session to the login page, which comes back to the case, and decides nothing', async () => {
      const { db, row } = await servedCase();
      const before = await traces(db, row.id);
      const login = `/log-in?next=%2Fcases%2F${String(row.id)}`;
      requireSession.mockResolvedValue({ ok: false, error: { kind: 'log-in', redirect: login } });

      await expect(excludeForPlayingTime(row)).rejects.toMatchObject({ to: login });

      expect(requireSession).toHaveBeenCalledExactlyOnceWith(`/cases/${String(row.id)}`);
      await expect(traces(db, row.id)).resolves.toStrictEqual(before);
      expect(steps).not.toContain(RUN_REQUESTED);
    });

    it('[TRV-58] cannot save a decision while the server cannot check the session', async () => {
      const { db, row } = await servedCase();
      requireSession.mockResolvedValue({ ok: false, error: { kind: 'database-not-configured' } });

      await expect(excludeForPlayingTime(row)).resolves.toStrictEqual(UNAVAILABLE);
      await expect(traces(db, row.id)).resolves.toMatchObject({ decisions: [], jobs: [] });
    });

    it('[TRV-14] cannot save a decision while the database is not configured', async () => {
      vi.mocked(getDb).mockResolvedValueOnce({
        ok: false,
        error: { kind: 'database-not-configured' },
      });

      await expect(
        decideCase(targetOf('exclude', 1, 1), formOf({ reason: 'playing_time' })),
      ).resolves.toStrictEqual(UNAVAILABLE);
      expect(steps).not.toContain(RUN_REQUESTED);
    });

    it('[TRV-14] [SEN-17] leaves no trace of a decision whose transaction fails before its end, and runs nothing', async () => {
      const { db, row } = await servedCase();
      const before = await traces(db, row.id);
      vi.mocked(wakeAt).mockRejectedValueOnce(new Error('The wake failed.'));

      await expect(excludeForPlayingTime(row)).rejects.toThrow('The wake failed.');

      await expect(traces(db, row.id)).resolves.toStrictEqual(before);
      expect(steps).not.toContain(RUN_REQUESTED);
      expect(refresh).not.toHaveBeenCalled();
    });
  });

  describe('keepFlaggedCase', () => {
    it('[SEN-16] [IHM-20] [CL-SEN-11] keeps the flag on the case, takes its item off the to-do list and calculates nothing again', async () => {
      const { db, row } = await servedCase();
      const flagId = await raiseFlag(db, row);
      const before = { toDo: await flagsToDo(db), traces: await traces(db, row.id) };

      await expect(keepFlaggedCase({ caseId: row.id, flagId })).resolves.toStrictEqual({
        status: 'succeeded',
        message: 'Case kept as it is: the flag stays on it, and its item has left the to-do list.',
      });

      expect([before.toDo, await flagsToDo(db)]).toStrictEqual([[flagId], []]);
      await expect(getCase(db, row.id)).resolves.toMatchObject({
        reviewFlags: [{ id: flagId, flag: 'first_game_with_new_team', acknowledgedAt: AT }],
      });
      await expect(traces(db, row.id)).resolves.toStrictEqual(before.traces);
      expect(steps).toStrictEqual(['committed', 'refreshed']);
    });

    it('[CL-IHM-19] says that a flag deleted meanwhile no longer exists', async () => {
      const { row } = await servedCase();

      await expect(keepFlaggedCase({ caseId: row.id, flagId: 999_999 })).resolves.toStrictEqual(
        GONE,
      );
      expect(refresh).not.toHaveBeenCalled();
    });

    it('[TRV-58] refuses a target that names no flag before it reads anything', async () => {
      await expect(keepFlaggedCase({ caseId: 1, flagId: -1 })).resolves.toStrictEqual(GONE);
      expect(requireSession).not.toHaveBeenCalled();
    });

    it('[TRV-58] sends a device without a session to the login page, and leaves the flag to do', async () => {
      const { db, row } = await servedCase();
      const flagId = await raiseFlag(db, row);
      requireSession.mockResolvedValue({
        ok: false,
        error: { kind: 'log-in', redirect: '/log-in' },
      });

      await expect(keepFlaggedCase({ caseId: row.id, flagId })).rejects.toMatchObject({
        to: '/log-in',
      });
      await expect(flagsToDo(db)).resolves.toStrictEqual([flagId]);
    });

    it('[TRV-14] cannot record the answer while the database is not configured', async () => {
      vi.mocked(getDb).mockResolvedValueOnce({
        ok: false,
        error: { kind: 'database-not-configured' },
      });

      await expect(keepFlaggedCase({ caseId: 1, flagId: 1 })).resolves.toStrictEqual(UNAVAILABLE);
    });
  });
});
