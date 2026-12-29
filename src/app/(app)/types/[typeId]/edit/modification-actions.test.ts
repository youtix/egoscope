import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  createTestDatabase,
  events,
  eventTypes,
  serveTestDatabase,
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
import { valueLabel } from '@/lib/wording';

import { modifyType } from './modification-actions';

import type { EditState } from './schema';
import type { supplementLines as SupplementLines } from './supplement-lines';
import type { Database } from '@/lib/db';
import type { requestRun as RequestRun } from '@/lib/scheduler';
import type { recordProposedSupplements as RecordProposedSupplements } from '@/lib/taxonomy';

const { requireSession, refresh, requestRun, recordProposedSupplements, supplementLines } =
  vi.hoisted(() => ({
    requireSession: vi.fn(),
    refresh: vi.fn(),
    requestRun: vi.fn<typeof RequestRun>(),
    recordProposedSupplements: vi.fn<typeof RecordProposedSupplements>(),
    supplementLines: vi.fn<typeof SupplementLines>(),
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
// The real read of the lines, watched, so that a test sees when it runs, and that it does not.
vi.mock(import('./supplement-lines'), async (importOriginal) => {
  const actual = await importOriginal();
  supplementLines.mockImplementation(actual.supplementLines);
  return { ...actual, supplementLines };
});

// Friday 20 November 2026, 9:00 Paris time.
const AT = toEpochMs(Date.UTC(2026, 10, 20, 8));
const SESSION = {
  ok: true,
  value: { id: 4, device: 'Phone', openedAt: AT, passwordStatus: 'chosen' },
} as const;
const TYPE_ID = 'practice-walkout';
const RENDERED = 1;
// The state of the form before its first submit.
const FIRST: EditState = { version: RENDERED };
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
const PRESET_CHANGED =
  'The sheet changed since the kind of change was preset, so nothing was saved: check the new preset, then save again.';
const GONE = 'This type no longer exists, so nothing was saved: go back to the list of types.';

/** A database of the test's own at a fixed instant, served as the process database. */
async function servedDatabase(): Promise<Database> {
  onTestFinished(installFakeClock(fixedClock(AT)));
  const database = await createTestDatabase();
  onTestFinished(database.close);
  onTestFinished(serveTestDatabase(database));
  return database.db;
}

/** A player whose import covered the type, with the import. */
async function profiledPlayer(db: Database, displayName: string) {
  const player = await insertUnmappedPlayer(db, { displayName });
  const request = await insertRequest(db, { playerId: player.id, types: PERIODS });
  return { player, imported: await insertImport(db, { request, covered: PERIODS }) };
}

/** Notes each transaction of `db` that commits from now on, in the steps it gives. */
function noteCommits(db: Database): string[] {
  const steps: string[] = [];
  const commit = db.transaction.bind(db);
  vi.spyOn(db, 'transaction').mockImplementation(async (work, config) => {
    const answer = await commit(work, config);
    steps.push('committed');
    return answer;
  });
  return steps;
}

/**
 * The validated research type at version 1, and one profiled player whose import covered
 * it, with one event of it qualified under that version.
 */
async function researchType(db: Database): Promise<void> {
  await insertEventType(db, { id: TYPE_ID, name: IN_FORCE.name });
  const { player, imported } = await profiledPlayer(db, 'Ansel Varrow');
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
const presetTo = (preset: 'formal' | 'substantive', version = RENDERED): EditState => ({
  version,
  preset,
});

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
// How many times the lines were read, without the database either.
const linesRead = () => supplementLines.mock.calls.length;

const UNCHANGED = {
  type: { definition: IN_FORCE.definition, version: 1, rowVersion: 1 },
  versions: [{ number: 1, supplements: 0 }],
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
    supplementLines.mockClear();
  });

  it.each([
    ['formal', 'a new example', { genericExample: 'A player leaves practice early.' }],
    ['substantive', 'a new dating rule', { datingRule: 'The day after.' }],
  ] as const)(
    '[TAX-22] [H-TAX-08] presets the qualification as %s for %s at the first step, and writes nothing',
    async (preset, _case, fields) => {
      const db = await servedDatabase();
      await researchType(db);

      const state = await modifyType(TYPE_ID, FIRST, sheetForm(fields));

      expect(state).toStrictEqual({ version: RENDERED, preset });
      await expect(stored(db)).resolves.toStrictEqual(UNCHANGED);
    },
  );

  it('[TAX-21] [TAX-22] saves a formal change without a new version, its reason in the history', async () => {
    const db = await servedDatabase();
    await researchType(db);
    const example = 'A player leaves practice early.';

    const state = await modifyType(
      TYPE_ID,
      { ...presetTo('formal'), current: [['Name', 'Practice exit']] },
      qualified(FORMAL, { genericExample: example }),
    );

    expect(state).toStrictEqual({
      version: RENDERED + 1,
      result: { kind: 'formal_change', typeId: TYPE_ID },
    });
    expect(refresh).toHaveBeenCalledOnce();
    expect(runsAsked()).toStrictEqual([]);
    await expect(stored(db)).resolves.toStrictEqual({
      ...UNCHANGED,
      type: { ...UNCHANGED.type, rowVersion: 2 },
      history: [{ kind: 'formal', scope: null, reason: FORMAL.reason }],
    });
  });

  it('[TAX-22] [TAX-24] [TAX-25] saves a substantive change as the next version, with what it did besides, then refreshes the screen', async () => {
    const db = await servedDatabase();
    await researchType(db);

    const state = await modifyType(
      TYPE_ID,
      presetTo('substantive'),
      qualified(SUBSTANTIVE('both'), { definition: WIDER }),
    );

    const effects = { broadening: { supplementsProposed: 1 }, narrowing: { markedToRequalify: 1 } };
    expect(state).toMatchObject({ version: RENDERED + 1, result: { versionNumber: 2, effects } });
    expect([refresh.mock.calls.length, runsAsked()]).toStrictEqual([1, []]);
    await expect(stored(db)).resolves.toMatchObject({
      type: { definition: WIDER, version: 2, rowVersion: 2 },
      versions: [{ supplements: 0 }, { number: 2, supplements: 1 }],
      history: [{ kind: 'substantive', scope: 'both', reason: REASON }],
    });
  });

  it('[CA-TAX-13] [TAX-24] [BKT-05] [SEN-46] ends a broadening on a supplement proposed for each of the three players whose backtest covered the type, their profile incomplete, read once the save has committed', async () => {
    const db = await servedDatabase();
    await researchType(db);
    await profiledPlayer(db, 'Bram Ostrow');
    await profiledPlayer(db, 'Corin Hale');
    const steps = noteCommits(db);
    const read = supplementLines.getMockImplementation();
    supplementLines.mockImplementationOnce(async (...given) => {
      steps.push('lines read');
      return (await read?.(...given)) ?? [];
    });

    const { result } = await modifyType(
      TYPE_ID,
      presetTo('substantive'),
      qualified(SUBSTANTIVE('broadens'), { definition: WIDER }),
    );

    const lines = ['Ansel Varrow', 'Bram Ostrow', 'Corin Hale'].map((player) => ({
      player,
      offer: { action: 'create' },
      warning: 'incomplete_profile',
    }));
    expect(result).toMatchObject({
      effects: { broadening: { supplementsProposed: 3, lines }, narrowing: null },
    });
    expect(valueLabel('CoverageWarningKind', 'incomplete_profile')).toBe('Incomplete profile');
    expect(steps).toStrictEqual(['committed', 'lines read']);
    await expect(stored(db)).resolves.toMatchObject({
      versions: [{ supplements: 0 }, { number: 2, supplements: 3 }],
    });
  });

  it('[TAX-24] [TAX-25] reads no line for a change that only narrows the type', async () => {
    const db = await servedDatabase();
    await researchType(db);

    const { result } = await modifyType(
      TYPE_ID,
      presetTo('substantive'),
      qualified(SUBSTANTIVE('narrows'), { definition: WIDER }),
    );

    expect(result).toMatchObject({
      effects: { broadening: null, narrowing: { markedToRequalify: 1 } },
    });
    expect(linesRead()).toBe(0);
  });

  it('[TAX-22] [H-TAX-08] writes nothing for a definition changed after a formal preset, and answers the new preset, which the owner may still set aside', async () => {
    const db = await servedDatabase();
    await researchType(db);
    const form = qualified(FORMAL, { definition: WIDER });

    const judged = await modifyType(TYPE_ID, presetTo('formal'), form);

    expect(judged).toStrictEqual({ ...presetTo('substantive'), message: PRESET_CHANGED });
    expect([refresh.mock.calls.length, runsAsked()]).toStrictEqual([0, []]);
    await expect(stored(db)).resolves.toStrictEqual(UNCHANGED);

    await expect(modifyType(TYPE_ID, judged, form)).resolves.toStrictEqual({
      version: RENDERED + 1,
      result: { kind: 'formal_change', typeId: TYPE_ID },
    });
  });

  it('[TAX-24] [CL-IHM-18] rolls the whole save back when recording the supplements fails', async () => {
    const db = await servedDatabase();
    await researchType(db);
    recordProposedSupplements.mockRejectedValueOnce(new Error('The recording failed.'));
    const form = qualified(SUBSTANTIVE('both'), { definition: WIDER });

    await expect(modifyType(TYPE_ID, presetTo('substantive'), form)).rejects.toThrow(
      'The recording failed.',
    );

    expect(refresh).not.toHaveBeenCalled();
    await expect(stored(db)).resolves.toStrictEqual(UNCHANGED);
  });

  it('[CL-TAX-20] [TAX-24] asks for a run of the calendar derivation once a substantive change of a calendar-derived type has committed, and for no formal one, and shows the save although the run is refused', async () => {
    const db = await servedDatabase();
    const birthday = await insertCalendarType(db);
    const steps = noteCommits(db);
    requestRun.mockImplementation(async (on, _registry, task) => {
      steps.push(`${task} requested ${on === db ? 'there' : 'elsewhere'}`);
      await Promise.resolve();
      return { ok: false, error: { kind: 'inactive_task' } };
    });
    const sheet = {
      ...IN_FORCE,
      name: birthday.name,
      datingRule: birthday.datingRule ?? '',
    };

    const formal = await modifyType(
      birthday.id,
      presetTo('formal'),
      qualified(FORMAL, { ...sheet, cautionNotes: 'Only for a known birth date.' }),
    );
    const substantive = await modifyType(
      birthday.id,
      presetTo('substantive', 2),
      qualified(SUBSTANTIVE('broadens'), {
        ...sheet,
        datingRule: 'The birthday or the day after.',
      }),
    );

    expect(formal).toStrictEqual({
      version: 2,
      result: { kind: 'formal_change', typeId: birthday.id },
    });
    expect(substantive).toStrictEqual({
      version: 3,
      result: {
        kind: 'substantive_change',
        typeId: birthday.id,
        versionNumber: 2,
        effects: { kind: 'calendar_derivation' },
      },
    });
    expect(steps).toStrictEqual(['committed', 'committed', 'calendar-derivation requested there']);
    expect(recordProposedSupplements.mock.calls.map((call) => call[2])).toStrictEqual([]);
    expect(linesRead()).toBe(0);
  });

  it.each([
    {
      preset: 'formal',
      of: 'a blank reason',
      fields: { ...FORMAL, reason: '', definition: WIDER },
    },
    {
      preset: 'formal',
      of: 'a blank name',
      fields: { ...SUBSTANTIVE('broadens'), name: '', definition: WIDER },
    },
    {
      preset: 'substantive',
      of: 'a threshold out of its bounds',
      fields: { ...FORMAL, coverageThresholdOutlets: '99999', coverageThresholdDays: '2' },
    },
  ])(
    '[CL-IHM-18] [TAX-22] shows the sheet as it now stands, and the preset $preset against it, for a stale save of $of, with no field error, no run and no line read',
    async ({ preset, fields }) => {
      const db = await servedDatabase();
      await researchType(db);
      await savedElsewhere(db);

      const state = await modifyType(TYPE_ID, presetTo('substantive'), qualified(fields));

      expect({
        errors: state.errors,
        preset: state.preset,
        version: state.version,
        definition: state.current?.[1],
      }).toStrictEqual({
        errors: undefined,
        preset,
        version: RENDERED + 1,
        definition: ['Definition', WIDER],
      });
      expect([runsAsked().length, refresh.mock.calls.length]).toStrictEqual([0, 0]);
      expect(linesRead()).toBe(0);
    },
  );

  it('[TAX-21] [DSN-10] refuses a missing reason and a blank definition beside their fields, with the preset of the sheet sent', async () => {
    const db = await servedDatabase();
    await researchType(db);

    const state = await modifyType(
      TYPE_ID,
      presetTo('formal'),
      qualified({ qualification: 'substantive', scope: 'narrows' }, { definition: '' }),
    );

    expect(state).toStrictEqual({
      version: RENDERED,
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

      const state = await modifyType(TYPE_ID, presetTo('formal'), qualified(qualification));

      expect(state).toStrictEqual({ ...presetTo('formal'), errors });
      await expect(stored(db)).resolves.toStrictEqual(UNCHANGED);
    },
  );

  it('[CL-IHM-19] [TAX-31] says that an unknown type, or one withdrawn meanwhile, was not modified', async () => {
    const db = await servedDatabase();
    await insertEventType(db, { id: TYPE_ID, name: IN_FORCE.name, ...WITHDRAWN });

    const answers = [
      await modifyType('no-such-type', FIRST, sheetForm()),
      await modifyType(TYPE_ID, { version: -1 }, sheetForm()),
      await modifyType('no-such-type', presetTo('formal'), qualified(FORMAL)),
      await modifyType(TYPE_ID, presetTo('formal'), qualified(FORMAL)),
    ];

    expect(answers).toStrictEqual([
      { ...FIRST, message: GONE },
      { version: 0, message: GONE },
      { ...presetTo('formal'), message: GONE },
      {
        ...presetTo('formal'),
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

    await expect(modifyType(TYPE_ID, presetTo('formal'), qualified(FORMAL))).rejects.toThrow(
      'NEXT_REDIRECT',
    );
    expect(requireSession).toHaveBeenCalledWith('/types/practice-walkout/edit');
    await expect(stored(db)).resolves.toStrictEqual(UNCHANGED);
  });
});
