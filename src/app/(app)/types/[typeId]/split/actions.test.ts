import { asc, eq, inArray } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  backtestCoveragePeriods,
  createTestDatabase,
  events,
  eventTypes,
  recalculationJobs,
  typeSheetVersions,
} from '@/lib/db';
import { checklistFieldName, sheetFieldNames, sheetPrefix } from '@/lib/screen-parts';
import { checklistFor } from '@/lib/taxonomy';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertCalendarType,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertPlayer,
  insertRequest,
  MEDIA_STORM,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { COVERS_MORE_FIELD } from './split-fields';

import type { SplitState } from './split-refusals';
import type { Database, getDb } from '@/lib/db';
import type { requestRun } from '@/lib/scheduler';

// The session check, the database behind `getDb()` and the run request: the same functions
// in every copy of the modules that a test loads afresh. What `redirect()` throws is the
// address it sends the device to. The supplements proposed stay real, but a test can make
// their read fail, a step after the split.
const harness = vi.hoisted(() => ({
  requireSession: vi.fn(),
  getDb: vi.fn<typeof getDb>(),
  requestRun: vi.fn<typeof requestRun>(),
  Redirected: class Redirected extends Error {
    readonly to: string;

    constructor(to: string) {
      super(`Redirected to ${to}`);
      this.to = to;
    }
  },
}));

vi.mock(import('@/lib/auth'), async (importOriginal) => ({
  ...(await importOriginal()),
  requireSession: harness.requireSession,
}));
vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDb: harness.getDb,
}));
vi.mock(import('@/lib/scheduler'), async (importOriginal) => ({
  ...(await importOriginal()),
  requestRun: harness.requestRun,
}));
vi.mock(import('@/lib/backtests'), async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, proposedSupplements: vi.fn(actual.proposedSupplements) };
});
vi.mock(import('next/navigation'), async (importOriginal) => ({
  ...(await importOriginal()),
  redirect: (to: string) => {
    throw new harness.Redirected(to);
  },
}));

// The database of the running test, which the action must ask its runs on.
const servedDb: { current: Database | null } = { current: null };
// The key under which `@/lib/db` keeps the databases it opened, which `transaction()` reads.
const OPENED_DATABASES = Symbol.for('egoscope.db.opened-databases');
// Friday 20 November 2026, 09:00 in Paris.
const AT = toEpochMs(Date.UTC(2026, 10, 20, 8));
// Two weeks before.
const BEFORE_SPLIT = toEpochMs(Date.UTC(2026, 10, 6, 8));
const FEUD = 'public-feud';
const RECORD = 'record-approach';
const COACH = 'answer-to-a-coach';
const COLUMNIST = 'answer-to-a-columnist';
const FIRST_GAME_ON = '2019-10-23';
const COVERED_UNTIL = '2026-11-02';
const IDLE: SplitState = { status: 'idle' };
const OPEN_SESSION = {
  ok: true,
  value: { id: 4, device: 'Phone', openedAt: AT, passwordStatus: 'chosen' },
} as const;
const POINTS = checklistFor({ calendarDerivation: null });
const SECOND_SHEET = sheetFieldNames(sheetPrefix(1));
const SHEET = {
  definition: 'A public answer of the player to one person.',
  inclusionCriteria: 'The player names the person in public.',
  exclusionCriteria: 'A private message that the press reports.',
  datingRule: 'The day of the first article that reports the answer.',
  genericExample: 'A player answers a columnist after a game.',
  documentationDifficulty: 'medium',
} as const;
const notDone = (message: string): SplitState => ({ status: 'failed', message });

/**
 * The runs that the action asked for, each by its task and whether it went to the test's
 * database: never the database itself, which a failed assertion would print whole.
 */
const runsRequested = () =>
  harness.requestRun.mock.calls.map(([calledDb, , task]) => ({
    isTestDatabase: calledDb === servedDb.current,
    task,
  }));

/** What a refusal leaves: the feud validated at its first row version, and nothing else written. */
const nothingSplit = (eventCount = 0) => ({
  types: [{ id: FEUD, status: 'validated', rowVersion: 1 }],
  coverage: [],
  counts: [],
  marks: Array.from({ length: eventCount }, () => ({ typeLinkMark: null })),
  jobCount: 0,
});

/** The fields of a complete sheet named `name` at `index`, its eight points confirmed. */
function sheetFields(index: number, name: string): Record<string, string> {
  const prefix = sheetPrefix(index);
  const names = sheetFieldNames(prefix);
  return {
    [names.name]: name,
    [names.definition]: SHEET.definition,
    [names.inclusionCriteria]: SHEET.inclusionCriteria,
    [names.exclusionCriteria]: SHEET.exclusionCriteria,
    [names.datingRule]: SHEET.datingRule,
    [names.genericExample]: SHEET.genericExample,
    [names.documentationDifficulty]: SHEET.documentationDifficulty,
    ...Object.fromEntries(POINTS.map((point) => [checklistFieldName(point, prefix), 'on'])),
  };
}

/** A form that holds `fields`, in their order. */
function formOf(fields: Readonly<Record<string, string>>): FormData {
  const formData = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    formData.set(name, value);
  }
  return formData;
}

/** The form of a split of two sheets, the coach and the columnist, with these fields over it. */
function form(fields: Readonly<Record<string, string>> = {}): FormData {
  return formOf({
    ...sheetFields(0, 'Answer to a coach'),
    ...sheetFields(1, 'Answer to a columnist'),
    ...fields,
  });
}

/**
 * The action, loaded afresh with the process's fake runtime cache, which holds the wake
 * plan, and the read of the supplements proposed that this copy of the action calls.
 */
async function load() {
  vi.resetModules();
  vi.stubEnv('EGOSCOPE_FAKES', 'runtime-cache');
  const [{ splitTypeAction }, backtests] = await Promise.all([
    import('./actions'),
    import('@/lib/backtests'),
  ]);
  return { splitTypeAction, proposedSupplements: vi.mocked(backtests.proposedSupplements) };
}

describe('splitTypeAction', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(AT)));
    const database = await createTestDatabase();
    onTestFinished(database.close);
    db = database.db;
    servedDb.current = db;
    vi.stubGlobal(OPENED_DATABASES, new Map([['pglite', Promise.resolve({ db })]]));
    harness.getDb.mockResolvedValue({ ok: true, db });
    harness.requireSession.mockResolvedValue(OPEN_SESSION);
    harness.requestRun.mockResolvedValue({ ok: true, deferred: false });
    await insertEventType(db);
    await insertEventType(db, { id: FEUD, name: 'Public feud' });
  }, DATABASE_TEST_TIMEOUT_MS);

  /** A player whose import covers `covered`, with one historical event of the feud. */
  async function profiled(source: 'p01' | 'p02' | 'p03', covered: readonly string[]) {
    const player = await insertPlayer(db, { source });
    const periods = covered.map((eventTypeId) => ({
      eventTypeId,
      startOn: FIRST_GAME_ON,
      endOn: COVERED_UNTIL,
    }));
    const request = await insertRequest(db, { playerId: player.id, types: periods });
    const imported = await insertImport(db, { request, covered: periods });
    await insertHistoricalEvent(db, {
      playerId: player.id,
      originImportId: imported.id,
      overrides: { eventTypeId: FEUD, sheetEventTypeId: FEUD },
    });
    return player;
  }

  const typeOf = async (typeId: string) => {
    const [row] = await db.select().from(eventTypes).where(eq(eventTypes.id, typeId));
    return row;
  };

  /**
   * What the split wrote, or left: the status and row version of the feud and of each new
   * type, the periods that the new types inherited, the supplements that each version 1
   * records, the marks of the feud's events and the recalculations recorded.
   */
  async function rowsAfter() {
    const types = await db
      .select({ id: eventTypes.id, status: eventTypes.status, rowVersion: eventTypes.rowVersion })
      .from(eventTypes)
      .where(inArray(eventTypes.id, [FEUD, COACH, COLUMNIST]))
      .orderBy(asc(eventTypes.id));
    const coverage = await db
      .select({
        playerId: backtestCoveragePeriods.playerId,
        eventTypeId: backtestCoveragePeriods.eventTypeId,
        startOn: backtestCoveragePeriods.startOn,
        endOn: backtestCoveragePeriods.endOn,
        sheetVersionNumber: backtestCoveragePeriods.sheetVersionNumber,
      })
      .from(backtestCoveragePeriods)
      .where(inArray(backtestCoveragePeriods.eventTypeId, [COACH, COLUMNIST]))
      .orderBy(asc(backtestCoveragePeriods.eventTypeId));
    const counts = await db
      .select({
        eventTypeId: typeSheetVersions.eventTypeId,
        versionNumber: typeSheetVersions.versionNumber,
        count: typeSheetVersions.supplementaryRequestsProposedCount,
      })
      .from(typeSheetVersions)
      .where(inArray(typeSheetVersions.eventTypeId, [COACH, COLUMNIST]))
      .orderBy(asc(typeSheetVersions.eventTypeId));
    const marks = await db
      .select({ typeLinkMark: events.typeLinkMark })
      .from(events)
      .where(eq(events.sheetEventTypeId, FEUD));
    const jobs = await db.select({ id: recalculationJobs.id }).from(recalculationJobs);
    return { types, coverage, counts, marks, jobCount: jobs.length };
  }

  it('[TAX-29] [CL-BKT-06] [TAX-26] validates both sheets in one act, withdraws the type, carries its coverage over and records the supplements, then starts the recalculation', async () => {
    const covered = await profiled('p01', [MEDIA_STORM, FEUD]);
    await profiled('p02', [MEDIA_STORM]);
    const { splitTypeAction } = await load();

    const state = await splitTypeAction({ typeId: FEUD, expectedVersion: 1 }, IDLE, form());

    expect(state).toStrictEqual({
      status: 'split',
      original: { id: FEUD, name: 'Public feud' },
      types: [
        { id: COACH, name: 'Answer to a coach', href: '/types/answer-to-a-coach' },
        { id: COLUMNIST, name: 'Answer to a columnist', href: '/types/answer-to-a-columnist' },
      ],
      toDistribute: { count: 2, href: '/types/public-feud/review-events' },
    });
    expect(await typeOf(COACH)).toMatchObject({
      splitFromTypeId: FEUD,
      datingRule: SHEET.datingRule,
      currentVersionNumber: 1,
    });
    const inherited = (eventTypeId: string) => ({
      playerId: covered.id,
      eventTypeId,
      startOn: FIRST_GAME_ON,
      endOn: COVERED_UNTIL,
      sheetVersionNumber: 0,
    });
    expect(await rowsAfter()).toStrictEqual({
      types: [
        { id: COACH, status: 'validated', rowVersion: 1 },
        { id: COLUMNIST, status: 'validated', rowVersion: 1 },
        { id: FEUD, status: 'withdrawn', rowVersion: 2 },
      ],
      coverage: [inherited(COACH), inherited(COLUMNIST)],
      // Only the player whose coverage lacked the feud, the second one, lacks the new types.
      counts: [
        { eventTypeId: COACH, versionNumber: 1, count: 1 },
        { eventTypeId: COLUMNIST, versionNumber: 1, count: 1 },
      ],
      marks: [{ typeLinkMark: 'to_distribute' }, { typeLinkMark: 'to_distribute' }],
      jobCount: 1,
    });
    expect(runsRequested()).toStrictEqual([{ isTestDatabase: true, task: 'recalculation' }]);
  });

  it('[CL-BKT-06] [CL-TAX-09] proposes a supplement to every player once the new types cover more, the inherited days no longer counting', async () => {
    await profiled('p01', [MEDIA_STORM, FEUD]);
    await profiled('p02', [MEDIA_STORM]);
    const { splitTypeAction } = await load();

    const state = await splitTypeAction(
      { typeId: FEUD, expectedVersion: 1 },
      IDLE,
      form({ [COVERS_MORE_FIELD]: 'on' }),
    );

    expect(state).toMatchObject({ status: 'split', toDistribute: { count: 2 } });
    expect(await rowsAfter()).toMatchObject({
      counts: [
        { eventTypeId: COACH, versionNumber: 1, count: 2 },
        { eventTypeId: COLUMNIST, versionNumber: 1, count: 2 },
      ],
    });
  });

  it('[TAX-26] [BKT-05] records on each version 1 the supplements proposed whatever their offer, the update of a request to do and the wait for one included', async () => {
    // Two players with a request to do for the media storm alone, the first created before
    // the split, which its update can add, the second at the very instant of the split.
    for (const [source, createdAt] of [
      ['p01', BEFORE_SPLIT],
      ['p02', AT],
    ] as const) {
      const player = await profiled(source, [MEDIA_STORM]);
      await insertRequest(db, {
        playerId: player.id,
        overrides: { createdAt: new Date(createdAt) },
      });
    }
    await profiled('p03', [MEDIA_STORM]);
    const { splitTypeAction, proposedSupplements } = await load();

    const state = await splitTypeAction({ typeId: FEUD, expectedVersion: 1 }, IDLE, form());

    expect(state).toMatchObject({ status: 'split' });
    const proposals = await proposedSupplements(db, { eventTypeId: COACH });
    expect(new Set(proposals.map(({ offer }) => offer.action))).toStrictEqual(
      new Set(['create', 'update', 'wait']),
    );
    expect(await rowsAfter()).toMatchObject({
      counts: [
        { eventTypeId: COACH, versionNumber: 1, count: 3 },
        { eventTypeId: COLUMNIST, versionNumber: 1, count: 3 },
      ],
    });
  });

  it('[CL-SEN-16] asks for the recalculation once the split is committed, and shows the split whatever the request answers', async () => {
    const transaction = vi.spyOn(db, 'transaction');
    const statesAtRun: string[] = [];
    harness.requestRun.mockImplementation(async () => {
      statesAtRun.push(...transaction.mock.settledResults.map(({ type }) => type));
      await Promise.resolve();
      return { ok: false, error: { kind: 'inactive_task' } };
    });
    const { splitTypeAction } = await load();

    const state = await splitTypeAction({ typeId: FEUD, expectedVersion: 1 }, IDLE, form());

    expect(statesAtRun).toStrictEqual(['fulfilled']);
    expect(state).toMatchObject({ status: 'split' });
  });

  it('[TAX-29] splits into three types when three sheets are sent', async () => {
    const { splitTypeAction } = await load();

    const state = await splitTypeAction(
      { typeId: FEUD, expectedVersion: 1 },
      IDLE,
      form(sheetFields(2, 'Answer to a referee')),
    );

    expect(state).toMatchObject({
      status: 'split',
      types: [
        { id: COACH, name: 'Answer to a coach' },
        { id: COLUMNIST, name: 'Answer to a columnist' },
        { id: 'answer-to-a-referee', name: 'Answer to a referee' },
      ],
      toDistribute: { count: 0 },
    });
  });

  it('[CL-IHM-18] refuses a split of a type changed meanwhile, with the type as it now stands, and saves nothing', async () => {
    await db
      .update(eventTypes)
      .set({ rowVersion: 3, definition: 'A dispute in public.' })
      .where(eq(eventTypes.id, FEUD));
    const { splitTypeAction } = await load();

    const state = await splitTypeAction({ typeId: FEUD, expectedVersion: 1 }, IDLE, form());

    expect(state).toStrictEqual({
      status: 'changed_elsewhere',
      message:
        'This changed on another device or in a scheduled task. Your input is kept below: compare it with the current version, then save again.',
      current: { version: 3, name: 'Public feud', definition: 'A dispute in public.' },
    });
    expect(await rowsAfter()).toStrictEqual({
      ...nothingSplit(),
      types: [{ id: FEUD, status: 'validated', rowVersion: 3 }],
    });
    expect(runsRequested()).toStrictEqual([]);
  });

  it('[CL-IHM-18] splits a type at a later row version when the form sends that version', async () => {
    await db.update(eventTypes).set({ rowVersion: 3 }).where(eq(eventTypes.id, FEUD));
    const { splitTypeAction } = await load();

    const state = await splitTypeAction({ typeId: FEUD, expectedVersion: 3 }, IDLE, form());

    expect(state).toMatchObject({ status: 'split' });
    expect(await typeOf(FEUD)).toMatchObject({ status: 'withdrawn', rowVersion: 4 });
  });

  it('[TAX-12] [TAX-29] refuses a sheet whose point is not confirmed, on its box, and saves nothing', async () => {
    const formData = form();
    formData.delete(checklistFieldName('no_real_person', sheetPrefix(1)));
    const { splitTypeAction } = await load();

    const state = await splitTypeAction({ typeId: FEUD, expectedVersion: 1 }, IDLE, formData);

    expect(state).toStrictEqual({
      status: 'sheet_refused',
      prefix: 'sheet-1-',
      errors: {
        'sheet-1-confirmed-no_real_person':
          'Confirm this point before you go on: The example names no real person.',
      },
    });
    expect(await rowsAfter()).toStrictEqual(nothingSplit());
    expect(runsRequested()).toStrictEqual([]);
  });

  it('[TAX-12] [TAX-29] gives a refused sheet and its errors by its own fields, once another sheet was removed', async () => {
    // The second sheet of three, at index 1, was removed: the sheets left are 0, 3 and 2.
    const formData = formOf({
      ...sheetFields(0, 'Answer to a coach'),
      ...sheetFields(3, 'Answer to a columnist'),
      ...sheetFields(2, 'Answer to a referee'),
    });
    formData.delete(checklistFieldName('no_real_person', sheetPrefix(3)));
    const forged = formOf({
      ...sheetFields(0, 'Answer to a coach'),
      ...sheetFields(3, 'Answer to a columnist'),
      [sheetFieldNames(sheetPrefix(3)).documentationDifficulty]: 'trivial',
    });
    const { splitTypeAction } = await load();

    const states = [
      await splitTypeAction({ typeId: FEUD, expectedVersion: 1 }, IDLE, formData),
      await splitTypeAction({ typeId: FEUD, expectedVersion: 1 }, IDLE, forged),
    ];

    expect(states).toStrictEqual([
      {
        status: 'sheet_refused',
        prefix: 'sheet-3-',
        errors: {
          'sheet-3-confirmed-no_real_person':
            'Confirm this point before you go on: The example names no real person.',
        },
      },
      {
        status: 'sheet_refused',
        prefix: 'sheet-3-',
        errors: { 'sheet-3-documentationDifficulty': 'Choose one of the values in the list.' },
      },
    ]);
    expect(await rowsAfter()).toStrictEqual(nothingSplit());
  });

  it('[TAX-01] refuses a forged choice of a sheet before reading the type, on its field', async () => {
    const { splitTypeAction } = await load();

    const state = await splitTypeAction(
      { typeId: FEUD, expectedVersion: 1 },
      IDLE,
      form({ [SECOND_SHEET.documentationDifficulty]: 'trivial' }),
    );

    expect(state).toStrictEqual({
      status: 'sheet_refused',
      prefix: 'sheet-1-',
      errors: { 'sheet-1-documentationDifficulty': 'Choose one of the values in the list.' },
    });
    expect(await rowsAfter()).toStrictEqual(nothingSplit());
    expect(runsRequested()).toStrictEqual([]);
  });

  it('[TAX-29] refuses a split of one sheet', async () => {
    const formData = formOf(sheetFields(0, 'Answer to a coach'));
    const { splitTypeAction } = await load();

    const state = await splitTypeAction({ typeId: FEUD, expectedVersion: 1 }, IDLE, formData);

    expect(state).toStrictEqual(
      notDone('Write at least two sheets: a split gives two new types or more.'),
    );
    expect(await rowsAfter()).toStrictEqual(nothingSplit());
    expect(runsRequested()).toStrictEqual([]);
  });

  it('[CL-TAX-20] refuses a split of a calendar-derived type, and of a type not validated', async () => {
    await insertCalendarType(db);
    await insertEventType(db, { id: RECORD, name: 'Record approach', status: 'proposed' });
    const { splitTypeAction } = await load();

    await expect(
      splitTypeAction({ typeId: 'birthday', expectedVersion: 1 }, IDLE, form()),
    ).resolves.toStrictEqual(
      notDone('This type is derived from the calendar, and such a type takes part in no split.'),
    );
    await expect(
      splitTypeAction({ typeId: RECORD, expectedVersion: 1 }, IDLE, form()),
    ).resolves.toStrictEqual(notDone('Proposed type: only a validated type can be split.'));
    expect(await rowsAfter()).toStrictEqual(nothingSplit());
    expect(runsRequested()).toStrictEqual([]);
  });

  it('[CL-IHM-19] refuses a type that no longer exists, and a target that the screen never bound', async () => {
    const { splitTypeAction } = await load();
    const gone = notDone('This type no longer exists: open the types list to choose another.');

    const states = [
      await splitTypeAction({ typeId: 'not-a-type', expectedVersion: 1 }, IDLE, form()),
      await splitTypeAction({ typeId: FEUD, expectedVersion: 1.5 }, IDLE, form()),
      await splitTypeAction({ typeId: '', expectedVersion: 1 }, IDLE, form()),
    ];

    expect(states).toStrictEqual([gone, gone, gone]);
    // The forged target stops before the session is checked.
    expect(harness.requireSession).toHaveBeenCalledExactlyOnceWith('/types/not-a-type/split');
    expect(await rowsAfter()).toStrictEqual(nothingSplit());
    expect(runsRequested()).toStrictEqual([]);
  });

  it('[TAX-29] keeps the type whole when a step after the split fails: the split, the coverage and the counts are one transaction', async () => {
    await profiled('p02', [MEDIA_STORM]);
    const { splitTypeAction, proposedSupplements } = await load();
    proposedSupplements
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(new Error('The read failed.'));

    await expect(
      splitTypeAction({ typeId: FEUD, expectedVersion: 1 }, IDLE, form()),
    ).rejects.toThrow('The read failed.');

    // The feud keeps its event, which nothing marked to distribute.
    expect(await rowsAfter()).toStrictEqual(nothingSplit(1));
    expect(runsRequested()).toStrictEqual([]);
  });

  it('[TRV-58] sends a device without a session to log in, and splits nothing', async () => {
    harness.requireSession.mockResolvedValue({
      ok: false,
      error: {
        kind: 'log-in',
        redirect: '/log-in?next=%2Ftypes%2Fpublic-feud%2Fsplit',
        ended: null,
      },
    });
    const { splitTypeAction } = await load();

    await expect(
      splitTypeAction({ typeId: FEUD, expectedVersion: 1 }, IDLE, form()),
    ).rejects.toStrictEqual(new harness.Redirected('/log-in?next=%2Ftypes%2Fpublic-feud%2Fsplit'));
    expect(harness.requireSession).toHaveBeenCalledExactlyOnceWith('/types/public-feud/split');
    expect(await rowsAfter()).toStrictEqual(nothingSplit());
    expect(runsRequested()).toStrictEqual([]);
  });

  it('[TRV-58] says that the split cannot be made now when the session cannot be checked, or the database reached', async () => {
    const { splitTypeAction } = await load();
    const unavailable = notDone(
      'The app cannot split this type right now: try again in a few minutes.',
    );
    harness.requireSession.mockResolvedValueOnce({
      ok: false,
      error: { kind: 'database-not-configured' },
    });

    await expect(
      splitTypeAction({ typeId: FEUD, expectedVersion: 1 }, IDLE, form()),
    ).resolves.toStrictEqual(unavailable);

    harness.getDb.mockResolvedValueOnce({ ok: false, error: { kind: 'database-not-configured' } });
    await expect(
      splitTypeAction({ typeId: FEUD, expectedVersion: 1 }, IDLE, form()),
    ).resolves.toStrictEqual(unavailable);
    expect(await rowsAfter()).toStrictEqual(nothingSplit());
    expect(runsRequested()).toStrictEqual([]);
  });
});
