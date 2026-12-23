import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase, eventTypes, serveTestDatabase, typeSheetVersions } from '@/lib/db';
import { DATABASE_TEST_TIMEOUT_MS, insertEventType, setOwnerParam } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { saveProposal } from './proposal-actions';

import type { EditState } from './schema';
import type { Database } from '@/lib/db';

const { requireSession, refresh } = vi.hoisted(() => ({
  requireSession: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock(import('@/lib/auth'), async (importOriginal) => ({
  ...(await importOriginal()),
  requireSession,
}));
vi.mock(import('next/cache'), async (importOriginal) => ({
  ...(await importOriginal()),
  refresh,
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

// Friday 20 November 2026, 9:00 Paris time.
const AT = toEpochMs(Date.UTC(2026, 10, 20, 8));
const SESSION = {
  ok: true,
  value: { id: 4, device: 'Phone', openedAt: AT, passwordStatus: 'chosen' },
} as const;
const TYPE_ID = 'bench-dispute';
const RENDERED = 1;
// The state of the form before its first submit.
const FIRST: EditState = { version: RENDERED };
// Every text of the sheet but its name, and its difficulty, each unlike the factories'.
const EVERY_TEXT = {
  definition: 'A player and his coach argue in front of the bench during a game.',
  inclusionCriteria: 'At least one camera shows the argument.',
  exclusionCriteria: 'A talk about the next play during a timeout.',
  datingRule: 'The day of the game.',
  genericExample: 'A player shouts at his coach as he leaves the court.',
  documentationDifficulty: 'hard',
  cautionNotes: 'Never name the coach.',
};
// The state after a sheet shown as changed elsewhere, which a refusal carries on.
const AFTER_NOTICE: EditState = { ...FIRST, current: [['Name', 'Bench quarrel']] };
const SAVED: EditState = {
  version: RENDERED + 1,
  result: { kind: 'proposal_saved', typeId: TYPE_ID },
};

/** A database of the test's own at a fixed instant, served as the process database. */
async function servedDatabase(): Promise<Database> {
  onTestFinished(installFakeClock(fixedClock(AT)));
  const database = await createTestDatabase();
  onTestFinished(database.close);
  onTestFinished(serveTestDatabase(database));
  return database.db;
}

/** The proposal that the tests edit, never validated. */
async function proposal(db: Database) {
  return insertEventType(db, { id: TYPE_ID, name: 'Bench dispute', status: 'proposed' });
}

/** The form of the proposal, sending `fields` by name, the others empty as a browser sends them. */
function sheetForm(fields: Readonly<Record<string, string>> = {}): FormData {
  const formData = new FormData();
  const sent = {
    name: 'Bench dispute',
    definition: '',
    inclusionCriteria: '',
    exclusionCriteria: '',
    datingRule: '',
    genericExample: '',
    documentationDifficulty: '',
    cautionNotes: '',
    coverageThresholdOutlets: '',
    coverageThresholdDays: '',
    switchedOffCriterion: '',
    ...fields,
  };
  for (const [name, value] of Object.entries(sent)) {
    formData.append(name, value);
  }
  return formData;
}

/** The stored sheet of the proposal: what the tests compare. */
async function stored(db: Database) {
  const [row] = await db
    .select({
      name: eventTypes.name,
      definition: eventTypes.definition,
      inclusionCriteria: eventTypes.inclusionCriteria,
      exclusionCriteria: eventTypes.exclusionCriteria,
      datingRule: eventTypes.datingRule,
      genericExample: eventTypes.genericExample,
      documentationDifficulty: eventTypes.documentationDifficulty,
      cautionNotes: eventTypes.cautionNotes,
      knownInAdvance: eventTypes.knownInAdvance,
      isIntimateSubject: eventTypes.isIntimateSubject,
      outlets: eventTypes.coverageThresholdOutlets,
      days: eventTypes.coverageThresholdDays,
      criterion: eventTypes.switchedOffCriterion,
      status: eventTypes.status,
      version: eventTypes.currentVersionNumber,
      rowVersion: eventTypes.rowVersion,
    })
    .from(eventTypes)
    .where(eq(eventTypes.id, TYPE_ID));
  return row;
}

/** The type moved on elsewhere, as another device's save moves it. */
async function savedElsewhere(db: Database): Promise<void> {
  await db
    .update(eventTypes)
    .set({ name: 'Bench quarrel', rowVersion: RENDERED + 1 })
    .where(eq(eventTypes.id, TYPE_ID));
}

describe('the save of a proposal', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  beforeEach(() => {
    requireSession.mockReset();
    requireSession.mockResolvedValue(SESSION);
    refresh.mockReset();
  });

  it('[TAX-01] [TAX-20] [CL-TAX-14] saves every element, the marks and the threshold, creates no version, then refreshes the screen', async () => {
    const db = await servedDatabase();
    await proposal(db);

    const state = await saveProposal(
      TYPE_ID,
      FIRST,
      sheetForm({
        name: '  Bench argument ',
        ...EVERY_TEXT,
        knownInAdvance: 'on',
        isIntimateSubject: 'on',
        coverageThresholdOutlets: '3',
        coverageThresholdDays: '2',
        switchedOffCriterion: 'injury_return',
      }),
    );

    expect(state).toStrictEqual(SAVED);
    expect(refresh).toHaveBeenCalledOnce();
    expect(requireSession).toHaveBeenCalledWith('/types/bench-dispute/edit');
    await expect(stored(db)).resolves.toStrictEqual({
      name: 'Bench argument',
      ...EVERY_TEXT,
      knownInAdvance: true,
      isIntimateSubject: true,
      outlets: 3,
      days: 2,
      criterion: 'injury_return',
      status: 'proposed',
      version: null,
      rowVersion: RENDERED + 1,
    });
    await expect(db.select().from(typeSheetVersions)).resolves.toStrictEqual([]);
  });

  it('[CL-TAX-17] lets a proposal switch off co-occurring cases while their parameter is on, and refuses it otherwise', async () => {
    const db = await servedDatabase();
    await proposal(db);

    const refused = await saveProposal(
      TYPE_ID,
      FIRST,
      sheetForm({ switchedOffCriterion: 'co_occurring' }),
    );
    await setOwnerParam(db, 'sensitivity.coOccurringCasesDoubtful', true);
    const saved = await saveProposal(
      TYPE_ID,
      FIRST,
      sheetForm({ switchedOffCriterion: 'co_occurring' }),
    );

    expect(refused).toStrictEqual({
      ...FIRST,
      errors: {
        switchedOffCriterion:
          'Co-occurring cases are not counted as doubtful at the moment, so they cannot be switched off: choose another criterion or none.',
      },
    });
    expect(saved).toStrictEqual(SAVED);
    await expect(stored(db)).resolves.toMatchObject({ criterion: 'co_occurring' });
  });

  it('[TAX-01] [CL-IHM-18] refuses a blank name beside its field, keeping the state the form carried', async () => {
    const db = await servedDatabase();
    await proposal(db);

    const state = await saveProposal(TYPE_ID, AFTER_NOTICE, sheetForm({ name: ' '.repeat(3) }));

    expect(state).toStrictEqual({
      ...AFTER_NOTICE,
      errors: { name: 'Enter a name for the type.' },
    });
    expect(refresh).not.toHaveBeenCalled();
    await expect(stored(db)).resolves.toMatchObject({ name: 'Bench dispute', rowVersion: 1 });
  });

  it('[TAX-01] refuses a choice that no form offers before anything is read', async () => {
    const db = await servedDatabase();
    await proposal(db);

    const state = await saveProposal(
      TYPE_ID,
      AFTER_NOTICE,
      sheetForm({ documentationDifficulty: 'extreme' }),
    );

    expect(state).toStrictEqual({
      ...AFTER_NOTICE,
      errors: { documentationDifficulty: 'Choose one of the values in the list.' },
    });
    await expect(stored(db)).resolves.toMatchObject({ rowVersion: 1 });
  });

  it.each([
    ['a blank name', { name: '' }],
    [
      'a threshold out of its bounds',
      { coverageThresholdOutlets: '99999', coverageThresholdDays: '2' },
    ],
    ['the sheet as the screen rendered it', {}],
  ])(
    '[CL-IHM-18] shows the sheet as it now stands for a stale save of %s, with no remark on the fields',
    async (_case, fields) => {
      const db = await servedDatabase();
      await proposal(db);
      await savedElsewhere(db);

      const state = await saveProposal(TYPE_ID, FIRST, sheetForm(fields));

      expect(state.errors).toBeUndefined();
      expect(state.version).toBe(RENDERED + 1);
      expect(state.current?.slice(0, 2)).toStrictEqual([
        ['Name', 'Bench quarrel'],
        ['Definition', 'Wide coverage of one player by the press in a short time.'],
      ]);
      expect(refresh).not.toHaveBeenCalled();
      await expect(stored(db)).resolves.toMatchObject({ name: 'Bench quarrel', rowVersion: 2 });
    },
  );

  it('[CL-IHM-18] applies the kept input to the sheet shown as changed elsewhere, by its version', async () => {
    const db = await servedDatabase();
    await proposal(db);
    await savedElsewhere(db);
    const shown = await saveProposal(TYPE_ID, FIRST, sheetForm({ name: 'Bench argument' }));

    const state = await saveProposal(TYPE_ID, shown, sheetForm({ name: 'Bench argument' }));

    expect(state).toStrictEqual({ ...SAVED, version: 3 });
    await expect(stored(db)).resolves.toMatchObject({ name: 'Bench argument', rowVersion: 3 });
  });

  it('[CL-IHM-19] [TAX-20] says that an unknown type, or one validated meanwhile, was not saved', async () => {
    const db = await servedDatabase();
    await insertEventType(db, { id: TYPE_ID, name: 'Bench dispute' });

    const validated = await saveProposal(TYPE_ID, FIRST, sheetForm());
    const gone = await saveProposal('no-such-type', FIRST, sheetForm());
    const forged = await saveProposal(TYPE_ID, { version: 0.5 }, sheetForm());

    expect(validated).toStrictEqual({
      ...FIRST,
      message:
        'This type is now Validated, so nothing was saved: reload the screen to see it as it stands.',
    });
    const goneMessage =
      'This type no longer exists, so nothing was saved: go back to the list of types.';
    expect(gone).toStrictEqual({ ...FIRST, message: goneMessage });
    expect(forged).toStrictEqual({ version: 0, message: goneMessage });
    expect(refresh).not.toHaveBeenCalled();
  });

  it.each([
    [TYPE_ID, '/types/bench-dispute/edit'],
    [42, '/types'],
  ])(
    '[TRV-58] sends a device without an open session for %j back through %s, and saves nothing',
    async (typeId, back) => {
      const db = await servedDatabase();
      await proposal(db);
      requireSession.mockResolvedValue({
        ok: false,
        error: { kind: 'no_session', redirect: '/login' },
      });

      await expect(saveProposal(typeId, FIRST, sheetForm({ name: 'X' }))).rejects.toMatchObject({
        to: back,
      });
      await expect(stored(db)).resolves.toMatchObject({ name: 'Bench dispute' });
    },
  );
});
