import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { proposedSupplements } from '@/lib/backtests';
import {
  calendarDerivationRequests,
  createTestDatabase,
  eventTypes,
  eventTypeStatusChanges,
  getDb,
  journalEntries,
  recalculationJobs,
  serveTestDatabase,
  typeSheetVersions,
} from '@/lib/db';
import { requestRun } from '@/lib/scheduler';
import { registry } from '@/lib/tasks';
import { recordProposedSupplements } from '@/lib/taxonomy';
import {
  BIRTHDAY,
  DATABASE_TEST_TIMEOUT_MS,
  insertCalendarType,
  insertEventType,
  insertImport,
  insertPlayer,
  insertRequest,
  MEDIA_STORM,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { reactivateTypeAction } from './reactivation-actions';

import type { Database } from '@/lib/db';
import type { RunRequest } from '@/lib/scheduler';
import type { ChecklistPoint } from '@/lib/taxonomy';

const { requireSession, refresh } = vi.hoisted(() => ({
  requireSession: vi.fn(),
  refresh: vi.fn(),
}));
// The real reads and writes, watched, so that one test finds no database after the commit,
// another has the record of the count fail, and a refusal is seen to read no supplement. What
// must not be called is counted: `not.toHaveBeenCalled()` would print its database.
vi.mock(import('@/lib/backtests'), async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, proposedSupplements: vi.fn(actual.proposedSupplements) };
});
vi.mock(import('@/lib/db'), async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, getDb: vi.fn(actual.getDb) };
});
vi.mock(import('@/lib/taxonomy'), async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, recordProposedSupplements: vi.fn(actual.recordProposedSupplements) };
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

// Wednesday 25 November 2026, 10:30 Paris time.
const AT = toEpochMs(Date.UTC(2026, 10, 25, 9, 30));
const EARLIER = new Date(Date.UTC(2026, 10, 1));
const SESSION = {
  ok: true,
  value: { id: 4, device: 'Phone', openedAt: AT, passwordStatus: 'chosen' },
} as const;
const TYPE_ID = 'courtside-quarrel';
const LOGIN = '/login?next=%2Ftypes%2Fcourtside-quarrel';
const WITHDRAWN = {
  status: 'withdrawn',
  withdrawalReasonKind: 'entered',
  withdrawalReason: 'Covered by the media storm.',
} as const;
const REACTIVATED = { status: 'succeeded', message: 'Type reactivated' } as const;
const RUN_ASKED: RunRequest = { ok: true, deferred: false };
const EVERY_POINT_BUT_DATING: readonly ChecklistPoint[] = [
  'public_fact',
  'yes_or_no_criteria',
  'single_type',
  'player_by_name',
  'independent_of_measured_game',
  'difficulty_given',
  'no_real_person',
];
const RESEARCH_POINTS: readonly ChecklistPoint[] = [...EVERY_POINT_BUT_DATING, 'dating_press'];
const CALENDAR_POINTS: readonly ChecklistPoint[] = [...EVERY_POINT_BUT_DATING, 'dating_schedule'];

/** A reactivation form whose boxes of `points` are checked. */
function checked(points: readonly ChecklistPoint[]): FormData {
  const formData = new FormData();
  for (const point of points) {
    formData.append(`confirmed-${point}`, 'on');
  }
  return formData;
}

/** Everything that a reactivation of `typeId` writes. */
async function traces(db: Database, typeId = TYPE_ID) {
  return {
    type: await db
      .select({
        status: eventTypes.status,
        version: eventTypes.rowVersion,
        kind: eventTypes.withdrawalReasonKind,
        reason: eventTypes.withdrawalReason,
      })
      .from(eventTypes)
      .where(eq(eventTypes.id, typeId)),
    transitions: await db
      .select({ from: eventTypeStatusChanges.fromStatus, to: eventTypeStatusChanges.toStatus })
      .from(eventTypeStatusChanges)
      .where(eq(eventTypeStatusChanges.eventTypeId, typeId)),
    journal: await db
      .select({ key: journalEntries.messageKey, typeId: journalEntries.eventTypeId })
      .from(journalEntries),
    recalculations: await db.select({ cause: recalculationJobs.cause }).from(recalculationJobs),
    derivations: await db
      .select({
        kind: calendarDerivationRequests.kind,
        cause: calendarDerivationRequests.cause,
        typeId: calendarDerivationRequests.eventTypeId,
      })
      .from(calendarDerivationRequests),
    versions: await db
      .select({
        number: typeSheetVersions.versionNumber,
        proposed: typeSheetVersions.supplementaryRequestsProposedCount,
      })
      .from(typeSheetVersions)
      .where(eq(typeSheetVersions.eventTypeId, typeId))
      .orderBy(asc(typeSheetVersions.versionNumber)),
  };
}

/** The calls of `requestRun`: whether each named the served database, and the tasks and task it named. */
function runRequests(db: Database) {
  return vi
    .mocked(requestRun)
    .mock.calls.map(([database, tasks, task]) => ({ served: database === db, tasks, task }));
}

/** The type `eventTypeId` over the years that a request plans or that an import covers. */
function covers(eventTypeId: string) {
  return { eventTypeId, startOn: '2019-10-23', endOn: '2026-11-02' };
}

/** A profiled player whose import covered `typeIds`. */
async function profiled(db: Database, source: 'p01' | 'p02' | 'p03' | 'p04', typeIds: string[]) {
  const player = await insertPlayer(db, { source });
  const request = await insertRequest(db, {
    playerId: player.id,
    types: typeIds.map((id) => covers(id)),
    overrides: { createdAt: EARLIER },
  });
  await insertImport(db, { request, covered: typeIds.map((id) => covers(id)) });
  return player;
}

describe('reactivateTypeAction', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    vi.clearAllMocks();
    requireSession.mockResolvedValue(SESSION);
    vi.mocked(requestRun).mockResolvedValue(RUN_ASKED);
    onTestFinished(installFakeClock(fixedClock(AT)));
    const database = await createTestDatabase();
    onTestFinished(database.close);
    onTestFinished(serveTestDatabase(database));
    db = database.db;
  }, DATABASE_TEST_TIMEOUT_MS);

  /** The research type that the owner withdrew. */
  async function withdrawn() {
    return insertEventType(db, { id: TYPE_ID, name: 'Courtside quarrel', ...WITHDRAWN });
  }

  it('[TAX-10] [TAX-32] [CL-TAX-11] validates a withdrawn type again, with a transition, the journal entry type_reactivated and a full recalculation, creates no version, then refreshes the page', async () => {
    const { rowVersion } = await withdrawn();

    const state = await reactivateTypeAction(
      { typeId: TYPE_ID, expectedVersion: rowVersion },
      checked(RESEARCH_POINTS),
    );

    expect(state).toStrictEqual(REACTIVATED);
    expect(requireSession).toHaveBeenCalledExactlyOnceWith('/types/courtside-quarrel');
    expect(refresh).toHaveBeenCalledOnce();
    await expect(traces(db)).resolves.toStrictEqual({
      type: [{ status: 'validated', version: rowVersion + 1, kind: null, reason: null }],
      transitions: [{ from: 'withdrawn', to: 'validated' }],
      journal: [{ key: 'type_reactivated', typeId: TYPE_ID }],
      recalculations: [{ cause: 'taxonomy_changed' }],
      derivations: [],
      versions: [{ number: 1, proposed: 0 }],
    });
  });

  it('[TAX-32] [BKT-05] [CL-BKT-25] records on the version in force the 3 supplements proposed for the type, whatever each one offers, and none of another type', async () => {
    await insertEventType(db);
    await insertEventType(db, { id: 'public-feud', name: 'Public feud' });
    const type = await insertEventType(db, {
      id: TYPE_ID,
      name: 'Courtside quarrel',
      currentVersionNumber: 2,
      ...WITHDRAWN,
    });
    await db.insert(typeSheetVersions).values({
      eventTypeId: TYPE_ID,
      versionNumber: 1,
      kind: 'validation',
      content: { name: type.name },
    });
    // Nothing to do; a request to do without the type; one that already plans it.
    await profiled(db, 'p01', [MEDIA_STORM]);
    const second = await profiled(db, 'p02', [MEDIA_STORM]);
    const third = await profiled(db, 'p03', [MEDIA_STORM]);
    await insertRequest(db, { playerId: second.id, overrides: { createdAt: EARLIER } });
    await insertRequest(db, {
      playerId: third.id,
      types: [covers(TYPE_ID)],
      overrides: { createdAt: EARLIER },
    });
    // Covered by his import; followed, but not profiled.
    await profiled(db, 'p04', [MEDIA_STORM, TYPE_ID]);
    await insertPlayer(db, { source: 'p05' });

    await expect(
      reactivateTypeAction(
        { typeId: TYPE_ID, expectedVersion: type.rowVersion },
        checked(RESEARCH_POINTS),
      ),
    ).resolves.toStrictEqual(REACTIVATED);

    const { versions } = await traces(db);
    expect(versions).toStrictEqual([
      { number: 1, proposed: 0 },
      { number: 2, proposed: 3 },
    ]);
    const proposals = await proposedSupplements(db, { eventTypeId: TYPE_ID });
    expect(new Set(proposals.map(({ offer }) => offer.action))).toStrictEqual(
      new Set(['create', 'update', 'wait']),
    );
  });

  it('[TAX-32] [CL-TAX-20] reactivates a calendar-derived type on its schedule point with a full derivation and no count, and asks for the derivation, then the recalculation', async () => {
    await insertEventType(db);
    await profiled(db, 'p01', [MEDIA_STORM]);
    const type = await insertCalendarType(db, WITHDRAWN);

    await expect(
      reactivateTypeAction(
        { typeId: BIRTHDAY, expectedVersion: type.rowVersion },
        checked(CALENDAR_POINTS),
      ),
    ).resolves.toStrictEqual(REACTIVATED);

    await expect(traces(db, BIRTHDAY)).resolves.toMatchObject({
      type: [{ status: 'validated' }],
      derivations: [{ kind: 'full', cause: 'type_reactivated', typeId: BIRTHDAY }],
      versions: [{ number: 1, proposed: 0 }],
    });
    expect(recordProposedSupplements).toHaveBeenCalledTimes(0);
    expect(runRequests(db)).toStrictEqual([
      { served: true, tasks: registry(), task: 'calendar-derivation' },
      { served: true, tasks: registry(), task: 'recalculation' },
    ]);
  });

  it('[CL-SEN-16] asks for the recalculation alone for a research type, once the reactivation committed', async () => {
    const { rowVersion } = await withdrawn();
    const steps: string[] = [];
    const begin = db.transaction.bind(db);
    vi.spyOn(db, 'transaction').mockImplementation(async (work, config) => {
      const result = await begin(work, config);
      steps.push('committed');
      return result;
    });
    vi.mocked(requestRun).mockImplementation(async () => {
      steps.push('run requested');
      await Promise.resolve();
      return RUN_ASKED;
    });

    await reactivateTypeAction(
      { typeId: TYPE_ID, expectedVersion: rowVersion },
      checked(RESEARCH_POINTS),
    );

    expect(steps).toStrictEqual(['committed', 'run requested']);
    expect(runRequests(db)).toStrictEqual([
      { served: true, tasks: registry(), task: 'recalculation' },
    ]);
  });

  it('[CL-SEN-16] shows the same answer when the runs are refused', async () => {
    const { rowVersion } = await withdrawn();
    vi.mocked(requestRun).mockResolvedValue({ ok: false, error: { kind: 'inactive_task' } });

    await expect(
      reactivateTypeAction(
        { typeId: TYPE_ID, expectedVersion: rowVersion },
        checked(RESEARCH_POINTS),
      ),
    ).resolves.toStrictEqual(REACTIVATED);
    expect(requestRun).toHaveBeenCalledOnce();
  });

  it('[CL-SEN-16] keeps the committed reactivation and asks for no run when the database cannot be read again', async () => {
    const { rowVersion } = await withdrawn();
    vi.mocked(getDb).mockResolvedValueOnce({
      ok: false,
      error: { kind: 'database-not-configured' },
    });

    await expect(
      reactivateTypeAction(
        { typeId: TYPE_ID, expectedVersion: rowVersion },
        checked(RESEARCH_POINTS),
      ),
    ).resolves.toStrictEqual(REACTIVATED);
    expect(requestRun).toHaveBeenCalledTimes(0);
    await expect(traces(db)).resolves.toMatchObject({ type: [{ status: 'validated' }] });
  });

  it('[TAX-32] rolls everything back when the record of the count throws, and asks for no run', async () => {
    const { rowVersion } = await withdrawn();
    const before = await traces(db);
    const failure = new Error('The count was not recorded.');
    vi.mocked(recordProposedSupplements).mockRejectedValueOnce(failure);

    await expect(
      reactivateTypeAction(
        { typeId: TYPE_ID, expectedVersion: rowVersion },
        checked(RESEARCH_POINTS),
      ),
    ).rejects.toThrow(failure);

    expect(recordProposedSupplements).toHaveBeenCalledOnce();
    expect(refresh).not.toHaveBeenCalled();
    expect(requestRun).toHaveBeenCalledTimes(0);
    await expect(traces(db)).resolves.toStrictEqual(before);
  });

  /** Tries a reactivation that must be refused: gives its answer, and proves that it wrote nothing, read no supplement and asked for no run. */
  async function refused(typeId: string, expectedVersion: number, points = RESEARCH_POINTS) {
    const before = await traces(db, typeId);
    const state = await reactivateTypeAction({ typeId, expectedVersion }, checked(points));
    await expect(traces(db, typeId)).resolves.toStrictEqual(before);
    expect(refresh).not.toHaveBeenCalled();
    expect(proposedSupplements).toHaveBeenCalledTimes(0);
    expect(requestRun).toHaveBeenCalledTimes(0);
    return state;
  }

  it('[TAX-12] [TAX-32] [CL-IHM-19] refuses unconfirmed points, each with its error on its own box', async () => {
    const { rowVersion } = await withdrawn();
    const single =
      'Confirm this point before you go on: No fact belongs both to this type and to another validated type.';
    const example = 'Confirm this point before you go on: The example names no real person.';
    const confirmed = RESEARCH_POINTS.filter(
      (point) => point !== 'single_type' && point !== 'no_real_person',
    );

    await expect(refused(TYPE_ID, rowVersion, confirmed)).resolves.toStrictEqual({
      status: 'failed',
      message: `${single} ${example}`,
      fieldErrors: {
        'confirmed-single_type': [single],
        'confirmed-no_real_person': [example],
      },
    });
  });

  it.each([
    {
      derived: 'a research type',
      typeId: TYPE_ID,
      insert: async () => withdrawn(),
      points: CALENDAR_POINTS,
      field: 'confirmed-dating_press',
      message:
        'Confirm this point before you go on: The dating rule gives a single reference date, established by a dated press source.',
    },
    {
      derived: 'a calendar-derived type',
      typeId: BIRTHDAY,
      insert: async () => insertCalendarType(db, WITHDRAWN),
      points: RESEARCH_POINTS,
      field: 'confirmed-dating_schedule',
      message:
        'Confirm this point before you go on: The dating rule gives a single reference date, established by the schedule.',
    },
  ])(
    '[TAX-32] [CL-TAX-20] takes the dating point of $derived from the stored type, never from the form',
    async ({ typeId, insert, points, field, message }) => {
      const { rowVersion } = await insert();

      await expect(refused(typeId, rowVersion, points)).resolves.toStrictEqual({
        status: 'failed',
        message,
        fieldErrors: { [field]: [message] },
      });
    },
  );

  it.each([
    ['every point confirmed', RESEARCH_POINTS],
    ['a point unconfirmed', []],
  ])(
    '[CL-IHM-18] refuses a stale version with %s, and shows the type as it now stands',
    async (_case, points) => {
      const { rowVersion } = await withdrawn();

      const state = await refused(TYPE_ID, rowVersion + 1, points);

      expect(state).toMatchObject({
        status: 'changed_elsewhere',
        message:
          'This changed on another device or in a scheduled task. Your input is kept below: compare it with the current version, then save again.',
        current: { version: rowVersion },
      });
      expect(state).toHaveProperty('current.facts.0', ['Status', 'Withdrawn']);
      expect(state).toHaveProperty('current.facts.1', ['Name', 'Courtside quarrel']);
    },
  );

  it.each([
    [
      'no longer withdrawn',
      { status: 'validated' },
      'This type is no longer withdrawn (its status is now Validated): reload the screen to see it.',
    ],
    [
      'absorbed by a merge',
      { status: 'withdrawn', withdrawalReasonKind: 'merged_into' },
      'This type was merged into another one and cannot be reactivated: use the type that replaced it.',
    ],
    [
      'withdrawn by a split',
      { status: 'withdrawn', withdrawalReasonKind: 'split_into' },
      'This type was split into new types and cannot be reactivated: use the types that replaced it.',
    ],
  ] as const)(
    '[TAX-10] [TAX-32] [CL-IHM-19] refuses a type %s, with its reason',
    async (_case, columns, message) => {
      const { rowVersion } = await insertEventType(db, { id: TYPE_ID, ...columns });

      await expect(refused(TYPE_ID, rowVersion)).resolves.toStrictEqual({
        status: 'failed',
        message,
        fieldErrors: {},
      });
    },
  );

  it('[CL-IHM-19] refuses a type that no longer exists', async () => {
    await expect(refused(TYPE_ID, 1)).resolves.toStrictEqual({
      status: 'failed',
      message: 'This item no longer exists',
      fieldErrors: {},
    });
  });

  it('[TRV-58] sends a device without a session to the login page, and changes nothing', async () => {
    const { rowVersion } = await withdrawn();
    requireSession.mockResolvedValue({
      ok: false,
      error: { kind: 'choose-password', redirect: LOGIN },
    });
    const before = await traces(db);

    await expect(
      reactivateTypeAction(
        { typeId: TYPE_ID, expectedVersion: rowVersion },
        checked(RESEARCH_POINTS),
      ),
    ).rejects.toStrictEqual(new Redirected(LOGIN));

    expect(requestRun).toHaveBeenCalledTimes(0);
    await expect(traces(db)).resolves.toStrictEqual(before);
  });
});
