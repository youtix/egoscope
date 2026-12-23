import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  createTestDatabase,
  events,
  eventTypes,
  typeSheetChanges,
  typeSheetVersions,
} from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertCalendarType,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertRequest,
  insertUnmappedPlayer,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { modifyType } from './modification-actions';

import type { EditState } from './schema';
import type { Database } from '@/lib/db';
import type { requestRun as RequestRun } from '@/lib/scheduler';
import type { recordProposedSupplements as RecordProposedSupplements } from '@/lib/taxonomy';

const { requireSession, refresh, requestRun, recordProposedSupplements } = vi.hoisted(() => ({
  requireSession: vi.fn(),
  refresh: vi.fn(),
  requestRun: vi.fn<typeof RequestRun>(),
  recordProposedSupplements: vi.fn<typeof RecordProposedSupplements>(),
}));
vi.mock(import('@/lib/auth'), async (importOriginal) => ({
  ...(await importOriginal()),
  requireSession,
}));
vi.mock(import('next/cache'), async (importOriginal) => ({
  ...(await importOriginal()),
  refresh,
}));
// The run request uses `after()`, which needs a request: the tests watch the call instead.
vi.mock(import('@/lib/scheduler'), async (importOriginal) => ({
  ...(await importOriginal()),
  requestRun,
}));
// The real recording, watched, so that a test can make the last step of the save fail.
vi.mock(import('@/lib/taxonomy'), async (importOriginal) => {
  const actual = await importOriginal();
  recordProposedSupplements.mockImplementation(actual.recordProposedSupplements);
  return { ...actual, recordProposedSupplements };
});

// The key under which `@/lib/db` keeps the process database, which `transaction()` opens.
const OPENED_DATABASES = Symbol.for('egoscope.db.opened-databases');
// Friday 20 November 2026, 9:00 Paris time.
const AT = toEpochMs(Date.UTC(2026, 10, 20, 8));
const SESSION = {
  ok: true,
  value: { id: 4, device: 'Phone', openedAt: AT, passwordStatus: 'chosen' },
} as const;
const TYPE_ID = 'practice-walkout';
const RENDERED = 1;
// The bound argument of the form, the type and the version the screen rendered.
const BOUND = { typeId: TYPE_ID, renderedVersion: RENDERED };
const PERIODS = [{ eventTypeId: TYPE_ID, startOn: '2023-10-24', endOn: '2026-11-08' }];
const REASON = 'The walkouts of a practice open to the press count too.';
const WIDER = 'A player leaves a practice, open to the press or not, before its end.';
// The sheet in force of the research type, the factories' media storm, as its form sends it.
const IN_FORCE = {
  name: 'Practice walkout',
  definition: 'Wide coverage of one player by the press in a short time.',
  inclusionCriteria: 'Three outlets or more write about the player within two days.',
  exclusionCriteria: 'The routine coverage of a game.',
  datingRule: 'The day of the first article.',
  genericExample: 'A player leads every sports page for two days.',
  documentationDifficulty: 'medium',
  cautionNotes: '',
  coverageThresholdOutlets: '',
  coverageThresholdDays: '',
};
const LISTED = 'Choose one of the values in the list.';
const SCOPE_REQUIRED =
  'Choose whether the substantive change broadens the type, narrows it or both.';
const WITHDRAWN = {
  status: 'withdrawn',
  withdrawalReasonKind: 'entered',
  withdrawalReason: 'Gone.',
} as const;
const GONE = 'This type no longer exists, so nothing was saved: go back to the list of types.';

/** A database of the test's own at a fixed instant, served as the process database. */
async function servedDatabase(): Promise<Database> {
  onTestFinished(installFakeClock(fixedClock(AT)));
  const database = await createTestDatabase();
  onTestFinished(database.close);
  vi.stubGlobal(OPENED_DATABASES, new Map([['pglite', Promise.resolve({ db: database.db })]]));
  return database.db;
}

/**
 * The validated research type at version 1, and one profiled player whose import covered
 * it, with one event of it qualified under that version.
 */
async function researchType(db: Database): Promise<void> {
  await insertEventType(db, { id: TYPE_ID, name: IN_FORCE.name });
  const player = await insertUnmappedPlayer(db, { displayName: 'Ansel Varrow' });
  const request = await insertRequest(db, { playerId: player.id, types: PERIODS });
  const imported = await insertImport(db, { request, covered: PERIODS });
  await insertHistoricalEvent(db, {
    playerId: player.id,
    originImportId: imported.id,
    overrides: { eventTypeId: TYPE_ID, sheetEventTypeId: TYPE_ID },
  });
}

/** The form of the sheet, the sheet in force with `fields` by name. */
function sheetForm(fields: Readonly<Record<string, string>> = {}): FormData {
  const formData = new FormData();
  const sent = { ...IN_FORCE, ...fields };
  for (const [name, value] of Object.entries(sent)) {
    formData.append(name, value);
  }
  return formData;
}

/** The form of the second step: the sheet with `fields`, and the qualification. */
function qualified(
  qualification: Readonly<Record<string, string>>,
  fields: Readonly<Record<string, string>> = {},
): FormData {
  return sheetForm({ ...fields, ...qualification });
}

const SUBSTANTIVE = (scope: string) => ({ qualification: 'substantive', scope, reason: REASON });
const FORMAL = { qualification: 'formal', reason: 'A clearer example.' };

/** The state after a first step that preset `preset`. */
const presetTo = (preset: 'formal' | 'substantive'): EditState => ({ preset });

/** What the type, its versions, its history and its event hold. */
async function stored(db: Database) {
  const [type] = await db
    .select({
      definition: eventTypes.definition,
      version: eventTypes.currentVersionNumber,
      rowVersion: eventTypes.rowVersion,
    })
    .from(eventTypes)
    .where(eq(eventTypes.id, TYPE_ID));
  const versions = await db
    .select({
      number: typeSheetVersions.versionNumber,
      isBroadening: typeSheetVersions.isBroadening,
      supplements: typeSheetVersions.supplementaryRequestsProposedCount,
    })
    .from(typeSheetVersions)
    .where(eq(typeSheetVersions.eventTypeId, TYPE_ID))
    .orderBy(typeSheetVersions.versionNumber);
  const history = await db
    .select({
      kind: typeSheetChanges.changeKind,
      scope: typeSheetChanges.substantiveScope,
      reason: typeSheetChanges.reason,
    })
    .from(typeSheetChanges)
    .where(eq(typeSheetChanges.eventTypeId, TYPE_ID));
  const marks = await db
    .select({ mark: events.typeLinkMark })
    .from(events)
    .where(eq(events.eventTypeId, TYPE_ID));
  return { type, versions, history, marks };
}

// The tasks whose run the saves asked for, without the database, which no failure prints.
const runsAsked = () => requestRun.mock.calls.map((call) => call[2]);

const UNCHANGED = {
  type: { definition: IN_FORCE.definition, version: 1, rowVersion: 1 },
  versions: [{ number: 1, isBroadening: false, supplements: 0 }],
  history: [],
  marks: [{ mark: null }],
};

/** Another device's save of the type, which moves its version on. */
async function savedElsewhere(db: Database): Promise<void> {
  await db
    .update(eventTypes)
    .set({ definition: WIDER, rowVersion: RENDERED + 1 })
    .where(eq(eventTypes.id, TYPE_ID));
}

describe('the modification of a validated sheet', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  beforeEach(() => {
    requireSession.mockReset();
    requireSession.mockResolvedValue(SESSION);
    refresh.mockReset();
    requestRun.mockReset();
    recordProposedSupplements.mockClear();
  });

  it.each([
    ['formal for a new example', { genericExample: 'A player leaves practice early.' }, 'formal'],
    ['substantive for a new definition', { definition: WIDER }, 'substantive'],
  ] as const)(
    '[TAX-22] [H-TAX-08] presets the qualification as %s at the first step, and writes nothing',
    async (_case, fields, preset) => {
      const db = await servedDatabase();
      await researchType(db);

      const state = await modifyType(BOUND, {}, sheetForm(fields));

      expect(state).toStrictEqual({ preset });
      await expect(stored(db)).resolves.toStrictEqual(UNCHANGED);
    },
  );

  it('[TAX-21] [TAX-22] saves a formal change without a new version, its reason in the history', async () => {
    const db = await servedDatabase();
    await researchType(db);
    const example = 'A player leaves practice early.';

    const state = await modifyType(
      BOUND,
      presetTo('formal'),
      qualified(FORMAL, { genericExample: example }),
    );

    expect(state).toStrictEqual({ result: { kind: 'formal_change', typeId: TYPE_ID } });
    expect(refresh).toHaveBeenCalledOnce();
    expect(runsAsked()).toStrictEqual([]);
    await expect(stored(db)).resolves.toStrictEqual({
      ...UNCHANGED,
      type: { ...UNCHANGED.type, rowVersion: 2 },
      history: [{ kind: 'formal', scope: null, reason: FORMAL.reason }],
    });
  });

  it.each(['broadens', 'both'])(
    '[TAX-24] [BKT-05] records on the new version of a change that %s the type the supplementary request it proposes, in the same save',
    async (scope) => {
      const db = await servedDatabase();
      await researchType(db);

      const state = await modifyType(
        BOUND,
        presetTo('substantive'),
        qualified(SUBSTANTIVE(scope), { definition: WIDER }),
      );

      expect(state).toStrictEqual({
        result: {
          kind: 'substantive_change',
          typeId: TYPE_ID,
          versionNumber: 2,
          effects: {
            kind: 'research',
            broadening: { supplementsProposed: 1 },
            narrowing: scope === 'both' ? { markedToRequalify: 1 } : null,
          },
        },
      });
      const { versions } = await stored(db);
      expect(versions).toStrictEqual([
        { number: 1, isBroadening: false, supplements: 0 },
        { number: 2, isBroadening: true, supplements: 1 },
      ]);
      expect(runsAsked()).toStrictEqual([]);
    },
  );

  it('[TAX-25] [CL-TAX-07] marks the earlier events to requalify on a narrowing, and proposes no supplement', async () => {
    const db = await servedDatabase();
    await researchType(db);

    const state = await modifyType(
      BOUND,
      presetTo('substantive'),
      qualified(SUBSTANTIVE('narrows'), { definition: 'A player leaves a closed practice.' }),
    );

    expect(state.result).toStrictEqual({
      kind: 'substantive_change',
      typeId: TYPE_ID,
      versionNumber: 2,
      effects: { kind: 'research', broadening: null, narrowing: { markedToRequalify: 1 } },
    });
    expect(recordProposedSupplements.mock.calls.map((call) => call[2])).toStrictEqual([]);
    await expect(stored(db)).resolves.toMatchObject({
      versions: [
        { number: 1, supplements: 0 },
        { number: 2, isBroadening: false, supplements: 0 },
      ],
      marks: [{ mark: 'to_requalify' }],
    });
  });

  it('[TAX-24] [CL-IHM-18] rolls the whole save back when recording the supplements fails', async () => {
    const db = await servedDatabase();
    await researchType(db);
    recordProposedSupplements.mockRejectedValueOnce(new Error('The recording failed.'));
    const form = qualified(SUBSTANTIVE('both'), { definition: WIDER });

    await expect(modifyType(BOUND, presetTo('substantive'), form)).rejects.toThrow(
      'The recording failed.',
    );

    expect(refresh).not.toHaveBeenCalled();
    await expect(stored(db)).resolves.toStrictEqual(UNCHANGED);
  });

  it('[CL-TAX-20] [C-38] asks for a run of the calendar derivation once a substantive change of a calendar-derived type is saved, and for no formal one', async () => {
    const db = await servedDatabase();
    const birthday = await insertCalendarType(db);
    const sheet = {
      ...IN_FORCE,
      name: birthday.name,
      datingRule: birthday.datingRule ?? '',
      genericExample: birthday.genericExample ?? '',
    };

    const formal = await modifyType(
      { typeId: birthday.id, renderedVersion: 1 },
      presetTo('formal'),
      qualified(FORMAL, { ...sheet, cautionNotes: 'Only for a known birth date.' }),
    );
    expect(runsAsked()).toStrictEqual([]);
    const substantive = await modifyType(
      { typeId: birthday.id, renderedVersion: 2 },
      presetTo('substantive'),
      qualified(SUBSTANTIVE('broadens'), {
        ...sheet,
        datingRule: 'The birthday or the day after.',
      }),
    );

    expect(formal).toStrictEqual({ result: { kind: 'formal_change', typeId: birthday.id } });
    expect(substantive).toStrictEqual({
      result: {
        kind: 'substantive_change',
        typeId: birthday.id,
        versionNumber: 2,
        effects: { kind: 'calendar_derivation' },
      },
    });
    expect(requestRun.mock.calls.map(([on, , task]) => [on === db, task])).toStrictEqual([
      [true, 'calendar-derivation'],
    ]);
    expect(recordProposedSupplements.mock.calls.map((call) => call[2])).toStrictEqual([]);
  });

  it.each([
    ['a blank reason', { ...SUBSTANTIVE('broadens'), reason: '' }, { definition: WIDER }],
    ['a blank name', SUBSTANTIVE('broadens'), { name: '', definition: WIDER }],
    [
      'a threshold out of its bounds',
      FORMAL,
      { coverageThresholdOutlets: '99999', coverageThresholdDays: '2' },
    ],
  ])(
    '[CL-IHM-18] shows the sheet as it now stands for a stale save of %s, with no field error and no run',
    async (_case, qualification, fields) => {
      const db = await servedDatabase();
      await researchType(db);
      await savedElsewhere(db);

      const state = await modifyType(
        BOUND,
        presetTo('substantive'),
        qualified(qualification, fields),
      );

      expect({
        errors: state.errors,
        preset: state.preset,
        rowVersion: state.current?.rowVersion,
        definition: state.current?.facts[1],
      }).toStrictEqual({
        errors: undefined,
        preset: 'substantive',
        rowVersion: RENDERED + 1,
        definition: ['Definition', WIDER],
      });
      expect([runsAsked().length, refresh.mock.calls.length]).toStrictEqual([0, 0]);
    },
  );

  it('[TAX-21] [DSN-10] refuses a blank reason and a blank definition beside their fields, keeping the preset', async () => {
    const db = await servedDatabase();
    await researchType(db);

    const state = await modifyType(
      BOUND,
      presetTo('substantive'),
      qualified({ ...SUBSTANTIVE('narrows'), reason: '  ' }, { definition: '' }),
    );

    expect(state).toStrictEqual({
      preset: 'substantive',
      errors: {
        definition: 'Definition is needed for a validated type: fill it in.',
        reason: 'Enter the reason for the change.',
      },
    });
    await expect(stored(db)).resolves.toStrictEqual(UNCHANGED);
  });

  it.each([
    [{ ...FORMAL, documentationDifficulty: 'extreme' }, { documentationDifficulty: LISTED }],
    [{ ...FORMAL, qualification: 'cosmetic' }, { qualification: LISTED }],
    [{ ...SUBSTANTIVE('widens') }, { scope: LISTED }],
    [{ ...SUBSTANTIVE(''), scope: '' }, { scope: SCOPE_REQUIRED }],
  ])(
    '[TAX-01] [TAX-22] refuses a choice that no form sends, or a substantive change without its scope, before the operation: %j',
    async (qualification, errors) => {
      const db = await servedDatabase();
      await researchType(db);

      const state = await modifyType(BOUND, presetTo('formal'), qualified(qualification));

      expect(state).toStrictEqual({ preset: 'formal', errors });
      await expect(stored(db)).resolves.toStrictEqual(UNCHANGED);
    },
  );

  it('[CL-IHM-19] [TAX-31] says that an unknown type, or one withdrawn meanwhile, was not modified', async () => {
    const db = await servedDatabase();
    await insertEventType(db, { id: TYPE_ID, name: IN_FORCE.name, ...WITHDRAWN });

    const unknown = { typeId: 'no-such-type', renderedVersion: RENDERED };

    const answers = [
      await modifyType(unknown, {}, sheetForm()),
      await modifyType({ ...BOUND, renderedVersion: -1 }, {}, sheetForm()),
      await modifyType(unknown, presetTo('formal'), qualified(FORMAL)),
      await modifyType(BOUND, presetTo('formal'), qualified(FORMAL)),
    ];

    expect(answers).toStrictEqual([
      { message: GONE },
      { message: GONE },
      { preset: 'formal', message: GONE },
      {
        preset: 'formal',
        message:
          'This type is now Withdrawn, so nothing was saved: reload the screen to see it as it stands.',
      },
    ]);
  });

  it('[TRV-58] sends a device without an open session back to the edit screen, and writes nothing', async () => {
    const db = await servedDatabase();
    await researchType(db);
    requireSession.mockResolvedValue({
      ok: false,
      error: { kind: 'no_session', redirect: '/login' },
    });

    await expect(modifyType(BOUND, presetTo('formal'), qualified(FORMAL))).rejects.toThrow(
      'NEXT_REDIRECT',
    );
    expect(requireSession).toHaveBeenCalledWith('/types/practice-walkout/edit');
    await expect(stored(db)).resolves.toStrictEqual(UNCHANGED);
  });
});
