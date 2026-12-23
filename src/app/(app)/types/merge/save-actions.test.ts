import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  createTestDatabase,
  eventTypes,
  recalculationJobs,
  serveTestDatabase,
  typeSheetVersions,
} from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertCalendarType,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertPlayer,
  insertRequest,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { COVERS_MORE_FIELD, COVERS_UNION_FIELD } from './merge-fields';
import { saveMerge } from './save-actions';

import type { SaveState, TypesToMerge, TypeToMerge } from './schema';
import type { inheritCoverage } from '@/lib/backtests';
import type { Database } from '@/lib/db';
import type { requestRun } from '@/lib/scheduler';

const harness = vi.hoisted(() => ({
  requireSession: vi.fn(),
  requestRun: vi.fn<typeof requestRun>(),
  inheritCoverage: vi.fn<typeof inheritCoverage>(),
  // What the transaction of the save and the run request did, in order.
  steps: new Array<string>(),
}));

/** What `redirect()` throws in these tests: the address it sends the device to. */
class Redirected extends Error {
  readonly to: string;

  constructor(to: string) {
    super(`Redirected to ${to}`);
    this.to = to;
  }
}

vi.mock(import('@/lib/auth'), async (importOriginal) => ({
  ...(await importOriginal()),
  requireSession: harness.requireSession,
}));
vi.mock(import('@/lib/scheduler'), async (importOriginal) => ({
  ...(await importOriginal()),
  requestRun: harness.requestRun,
}));
// The real inheritance, watched, so that a test makes this later step fail.
vi.mock(import('@/lib/backtests'), async (importOriginal) => {
  const original = await importOriginal();
  harness.inheritCoverage.mockImplementation(original.inheritCoverage);
  return { ...original, inheritCoverage: harness.inheritCoverage };
});
vi.mock(import('next/navigation'), async (importOriginal) => ({
  ...(await importOriginal()),
  redirect: (to: string) => {
    throw new Redirected(to);
  },
}));

const AT = toEpochMs(Date.UTC(2026, 10, 25, 9, 30));
const RIFT = 'locker-room-rift';
const FEUD = 'public-feud';
const POINTS = [
  'public_fact',
  'yes_or_no_criteria',
  'single_type',
  'player_by_name',
  'independent_of_measured_game',
  'dating_press',
  'difficulty_given',
  'no_real_person',
];
const CONTENT = {
  name: 'Public rift',
  definition: 'A quarrel of the player with his team or in public.',
  inclusionCriteria: 'Two outlets report it.',
  exclusionCriteria: 'A joke.',
  datingRule: 'The day of the first article.',
  genericExample: 'A player answers his coach in the press.',
  documentationDifficulty: 'medium',
  [COVERS_UNION_FIELD]: 'no',
  [COVERS_MORE_FIELD]: 'yes',
  ...Object.fromEntries(POINTS.map((point) => [`confirmed-${point}`, 'on'])),
};
const UNAVAILABLE = 'The app cannot merge these types right now: try again in a few minutes.';

/** The fields that a test sends otherwise than `CONTENT` does. */
type Changes = Readonly<Partial<Record<string, string>>>;

/** The form of the merge, complete, with `changes`; a field changed to `undefined` is left out. */
function form(changes: Changes = {}): FormData {
  const formData = new FormData();
  const sent: Changes = { ...CONTENT, ...changes };
  for (const [name, value] of Object.entries(sent)) {
    if (value !== undefined) {
      formData.append(name, value);
    }
  }
  return formData;
}

const idle = (types: TypesToMerge): SaveState => ({ types, status: 'idle' });
const refusal = (types: TypesToMerge, message: string): SaveState => ({
  types,
  status: 'refused',
  message,
  errors: {},
});

/** The state, version number and row version of each type, by identifier, the seeded proposals left out. */
async function typesOf(db: Database) {
  const rows = await db.select().from(eventTypes).orderBy(asc(eventTypes.id));
  return rows
    .filter((row) => row.id === RIFT || row.id === FEUD)
    .map((row) => [row.id, row.status, row.currentVersionNumber, row.rowVersion]);
}

describe('saveMerge', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let types: TypesToMerge;
  let untouched: Awaited<ReturnType<typeof typesOf>>;

  /** A validated type written for the test, as the screen shows it. */
  async function shownType(id: string, name: string): Promise<TypeToMerge> {
    const row = await insertEventType(db, { id, name });
    return { typeId: id, name, expectedVersion: row.rowVersion };
  }

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(AT)));
    const database = await createTestDatabase();
    onTestFinished(database.close);
    onTestFinished(serveTestDatabase(database));
    ({ db } = database);
    harness.steps.length = 0;
    // The real transaction, whose commit is noted, so that a test sees what comes after it.
    const transaction = db.transaction.bind(db);
    vi.spyOn(db, 'transaction').mockImplementation(async (work, config) => {
      const committed = await transaction(work, config);
      harness.steps.push('committed');
      return committed;
    });
    harness.requireSession.mockReset().mockResolvedValue({
      ok: true,
      value: { id: 4, device: 'Phone', openedAt: AT, passwordStatus: 'chosen' },
    });
    harness.requestRun.mockReset().mockImplementation(async (_db, _registry, task) => {
      harness.steps.push(`run requested: ${task}`);
      await Promise.resolve();
      return { ok: true, deferred: false };
    });
    types = {
      survivor: await shownType(RIFT, 'Locker room rift'),
      absorbed: [await shownType(FEUD, 'Public feud')],
    };
    untouched = await typesOf(db);
    harness.steps.length = 0;
  }, DATABASE_TEST_TIMEOUT_MS);

  /** Nothing of a merge was saved, and no run was asked for. */
  async function expectNothingSaved(): Promise<void> {
    await expect(typesOf(db)).resolves.toStrictEqual(untouched);
    await expect(db.select().from(recalculationJobs)).resolves.toStrictEqual([]);
    expect(harness.requestRun).toHaveBeenCalledTimes(0);
  }

  it('[TRV-58] checks the session first, and sends a device without one back to the screen with nothing saved', async () => {
    harness.requireSession.mockResolvedValue({
      ok: false,
      error: { kind: 'log-in', redirect: '/log-in?next=%2Ftypes%2Fmerge', ended: null },
    });

    await expect(saveMerge(idle(types), form())).rejects.toMatchObject({ to: '/types/merge' });
    expect(harness.requireSession).toHaveBeenCalledExactlyOnceWith('/types/merge');
    await expectNothingSaved();
  });

  it('[TRV-58] says that the merge cannot be saved now when the session cannot be checked', async () => {
    harness.requireSession.mockResolvedValue({
      ok: false,
      error: { kind: 'database-not-configured' },
    });

    await expect(saveMerge(idle(types), form())).resolves.toStrictEqual(
      refusal(types, UNAVAILABLE),
    );
    await expectNothingSaved();
  });

  it('[TAX-27] says that the merge cannot be saved now on a server without a database', async () => {
    // A preview with the fakes switch: the one valid Vercel configuration without a URL.
    vi.stubEnv('VERCEL_ENV', 'preview');
    vi.stubEnv('EGOSCOPE_FAKES', 'all');
    vi.resetModules();
    const { saveMerge: saveWithoutDatabase } = await import('./save-actions');

    await expect(saveWithoutDatabase(idle(types), form())).resolves.toStrictEqual(
      refusal(types, UNAVAILABLE),
    );
    expect(harness.requestRun).toHaveBeenCalledTimes(0);
  });

  it('[TAX-27] [TAX-25] [CL-TAX-08] saves the merge with the two answers as given, then asks for the recalculation once it is committed', async () => {
    const player = await insertPlayer(db);
    const request = await insertRequest(db, {
      playerId: player.id,
      types: [{ eventTypeId: FEUD, startOn: '2024-01-01', endOn: '2025-01-01' }],
    });
    const { id: originImportId } = await insertImport(db, { request, covered: [] });
    await insertHistoricalEvent(db, {
      playerId: player.id,
      originImportId,
      overrides: { eventTypeId: FEUD, sheetEventTypeId: FEUD },
    });
    harness.steps.length = 0;

    await expect(saveMerge(idle(types), form())).resolves.toStrictEqual({
      types,
      status: 'saved',
      survivorName: 'Public rift',
      versionNumber: 2,
      eventsToReview: 1,
    });

    await expect(typesOf(db)).resolves.toStrictEqual([
      [RIFT, 'validated', 2, types.survivor.expectedVersion + 1],
      [FEUD, 'withdrawn', 1, (types.absorbed[0]?.expectedVersion ?? 0) + 1],
    ]);
    const [version] = await db
      .select({
        coversUnion: typeSheetVersions.mergeCoversUnion,
        isBroadening: typeSheetVersions.isBroadening,
      })
      .from(typeSheetVersions)
      .where(eq(typeSheetVersions.kind, 'merge'));
    expect(version).toStrictEqual({ coversUnion: false, isBroadening: true });
    expect(harness.steps).toStrictEqual(['committed', 'run requested: recalculation']);
  });

  it('[TAX-27] answers the merge saved whatever the run request answers, and no count when the sheet covers the union', async () => {
    harness.requestRun.mockResolvedValue({ ok: false, error: { kind: 'inactive_task' } });

    await expect(
      saveMerge(idle(types), form({ [COVERS_UNION_FIELD]: 'yes' })),
    ).resolves.toStrictEqual({
      types,
      status: 'saved',
      survivorName: 'Public rift',
      versionNumber: 2,
      eventsToReview: null,
    });
  });

  it.each([
    [
      'a name left empty and a threshold out of its bounds',
      { name: ' ', coverageThresholdOutlets: '1', coverageThresholdDays: '2' },
      {
        name: 'Enter a name for the type.',
        coverageThresholdOutlets:
          'Give the coverage threshold in whole numbers, 2 to 10 outlets within 1 to 7 days, or leave both empty.',
      },
    ],
    [
      'elements left empty, the name still "text not kept"',
      { name: 'text not kept', datingRule: '' },
      {
        name: 'Enter a name for the type.',
        datingRule: 'Dating rule is needed for a validated type: fill it in.',
      },
    ],
    [
      'a point not confirmed',
      { 'confirmed-single_type': undefined },
      {
        'confirmed-single_type':
          'Confirm this point before you go on: No fact belongs both to this type and to another validated type.',
      },
    ],
    [
      'a difficulty outside its list',
      { documentationDifficulty: 'impossible' },
      { documentationDifficulty: 'Choose one of the values in the list.' },
    ],
    [
      'a question without an answer',
      { [COVERS_MORE_FIELD]: undefined },
      {
        [COVERS_MORE_FIELD]:
          'Answer yes or no: Does the merged sheet also cover facts that none of these sheets covers?',
      },
    ],
  ])(
    '[TAX-27] [TAX-12] refuses %s beside its field, with nothing saved',
    async (_what, fields, errors) => {
      await expect(saveMerge(idle(types), form(fields))).resolves.toStrictEqual({
        types,
        status: 'refused',
        message: undefined,
        errors,
      });
      await expectNothingSaved();
    },
  );

  it('[TAX-27] refuses in the summary a forged choice of types, naming the type given twice', async () => {
    const { survivor, absorbed } = types;
    const cases: readonly (readonly [TypesToMerge, string])[] = [
      [{ survivor, absorbed: [] }, 'Choose two types or more to merge.'],
      [
        { survivor, absorbed: [survivor] },
        'The surviving type cannot be merged into itself: choose the types again.',
      ],
      [
        { survivor, absorbed: [...absorbed, ...absorbed] },
        'Public feud is chosen twice: choose the types again.',
      ],
      [
        { survivor, absorbed: [{ ...survivor, typeId: 'no-such-type' }] },
        'One of the chosen types no longer exists: choose the types again.',
      ],
      [
        { survivor, absorbed: [{ ...survivor, typeId: '' }] },
        'One of the chosen types no longer exists: choose the types again.',
      ],
    ];
    for (const [sent, message] of cases) {
      await expect(saveMerge(idle(sent), form())).resolves.toStrictEqual(refusal(sent, message));
    }
    await expectNothingSaved();
  });

  it('[TAX-27] refuses by its name a type withdrawn elsewhere since the choice, before its stale version', async () => {
    await db
      .update(eventTypes)
      .set({
        status: 'withdrawn',
        withdrawalReasonKind: 'entered',
        withdrawalReason: 'Too broad.',
        rowVersion: 9,
      })
      .where(eq(eventTypes.id, FEUD));
    untouched = await typesOf(db);

    await expect(saveMerge(idle(types), form())).resolves.toStrictEqual(
      refusal(
        types,
        'Public feud is not a validated type, so it cannot be merged: choose another type.',
      ),
    );
    await expectNothingSaved();
  });

  it('[CL-TAX-20] refuses by its name a type derived from the calendar', async () => {
    const birthday = await insertCalendarType(db);
    const sent = {
      ...types,
      absorbed: [
        { typeId: birthday.id, name: birthday.name, expectedVersion: birthday.rowVersion },
      ],
    };

    await expect(saveMerge(idle(sent), form())).resolves.toStrictEqual(
      refusal(
        sent,
        "Player's birthday is derived from the calendar and takes part in no merge: choose another type.",
      ),
    );
    await expectNothingSaved();
  });

  it('[CL-IHM-18] [CL-IHM-34] shows each type changed elsewhere as it now stands before any remark on the input, and expects from then on the version it showed', async () => {
    const [feud] = types.absorbed;
    const riftVersion = types.survivor.expectedVersion + 1;
    const feudVersion = (feud?.expectedVersion ?? 0) + 1;
    await db
      .update(eventTypes)
      .set({ definition: 'A quarrel.', rowVersion: riftVersion })
      .where(eq(eventTypes.id, RIFT));
    await db
      .update(eventTypes)
      .set({ name: 'Open feud', rowVersion: feudVersion })
      .where(eq(eventTypes.id, FEUD));

    const first = await saveMerge(idle(types), form({ name: '' }));

    expect(first).toMatchObject({
      status: 'changed_elsewhere',
      current: { name: 'Locker room rift', definition: 'A quarrel.' },
    });
    const survivor = { ...types.survivor, expectedVersion: riftVersion };
    expect(first.types).toStrictEqual({ survivor, absorbed: types.absorbed });
    expect(harness.requestRun).toHaveBeenCalledTimes(0);

    const second = await saveMerge(first, form());

    expect(second).toStrictEqual({
      types: {
        survivor,
        absorbed: [{ typeId: FEUD, name: 'Open feud', expectedVersion: feudVersion }],
      },
      status: 'changed_elsewhere',
      current: {
        name: 'Open feud',
        definition: 'Wide coverage of one player by the press in a short time.',
        inclusionCriteria: 'Three outlets or more write about the player within two days.',
        exclusionCriteria: 'The routine coverage of a game.',
        datingRule: 'The day of the first article.',
        knownInAdvance: false,
        genericExample: 'A player leads every sports page for two days.',
        documentationDifficulty: 'medium',
        cautionNotes: null,
        isIntimateSubject: false,
        coverageThresholdOutlets: null,
        coverageThresholdDays: null,
      },
    });
    await expect(saveMerge(second, form())).resolves.toMatchObject({ status: 'saved' });
  });

  it('[TAX-27] saves nothing and asks for no run when a step after the merge fails', async () => {
    harness.inheritCoverage.mockRejectedValueOnce(new Error('The inheritance failed.'));

    await expect(saveMerge(idle(types), form())).rejects.toThrow('The inheritance failed.');

    await expectNothingSaved();
  });
});
