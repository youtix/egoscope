import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  createTestDatabase,
  eventTypes,
  journalEntries,
  recalculationJobs,
  serveTestDatabase,
  typeSheetChanges,
} from '@/lib/db';
import { DATABASE_TEST_TIMEOUT_MS, insertEventType, setOwnerParam } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { switchCriterion } from './criterion-actions';

import type { CriterionState } from './criterion-form';
import type { Database } from '@/lib/db';
import type { requestRun as RequestRun } from '@/lib/scheduler';
import type { setSwitchedOffCriterion as SetSwitchedOffCriterion } from '@/lib/taxonomy';

const { requireSession, refresh, requestRun, setSwitchedOffCriterion } = vi.hoisted(() => ({
  requireSession: vi.fn(),
  refresh: vi.fn(),
  requestRun: vi.fn<typeof RequestRun>(),
  setSwitchedOffCriterion: vi.fn<typeof SetSwitchedOffCriterion>(),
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
// The real operation, watched, so that a test can fail the transaction after its writes.
vi.mock(import('@/lib/taxonomy'), async (importOriginal) => {
  const actual = await importOriginal();
  setSwitchedOffCriterion.mockImplementation(actual.setSwitchedOffCriterion);
  return { ...actual, setSwitchedOffCriterion };
});

// Friday 20 November 2026, 9:00 Paris time.
const AT = toEpochMs(Date.UTC(2026, 10, 20, 8));
const SESSION = {
  ok: true,
  value: { id: 4, device: 'Phone', openedAt: AT, passwordStatus: 'chosen' },
} as const;
// The validated type that the factories insert by default.
const TYPE_ID = 'media-storm';
const RENDERED = 1;
// The state of the form before its first submit.
const FIRST: CriterionState = { version: RENDERED };
const FIELD = 'switchedOffCriterion';
const NOT_OFFERED =
  'Co-occurring cases are not counted as doubtful at the moment, so they cannot be switched off: choose another criterion or none.';
const GONE = 'This type no longer exists, so nothing was saved: go back to the list of types.';

/** A database of the test's own at a fixed instant, served as the process database. */
async function servedDatabase(): Promise<Database> {
  onTestFinished(installFakeClock(fixedClock(AT)));
  const database = await createTestDatabase();
  onTestFinished(database.close);
  onTestFinished(serveTestDatabase(database));
  return database.db;
}

/** The form of the criterion, `value` chosen. */
function chosen(value: string): FormData {
  const formData = new FormData();
  formData.append(FIELD, value);
  return formData;
}

/** What the type, its history, its journal and the recalculations hold. */
async function stored(db: Database) {
  const [type] = await db
    .select({ criterion: eventTypes.switchedOffCriterion, rowVersion: eventTypes.rowVersion })
    .from(eventTypes)
    .where(eq(eventTypes.id, TYPE_ID));
  const history = await db
    .select({
      kind: typeSheetChanges.changeKind,
      before: typeSheetChanges.contentBefore,
      after: typeSheetChanges.contentAfter,
    })
    .from(typeSheetChanges);
  const journal = await db
    .select({ messageKey: journalEntries.messageKey, typeId: journalEntries.eventTypeId })
    .from(journalEntries);
  const jobs = await db.select({ cause: recalculationJobs.cause }).from(recalculationJobs);
  return { type, history, journal, jobs };
}

const unchanged = (criterion: string | null = null, rowVersion = RENDERED) => ({
  type: { criterion, rowVersion },
  history: [],
  journal: [],
  jobs: [],
});

// The tasks whose run the saves asked for, without the database, which no failure prints.
const runsAsked = () => requestRun.mock.calls.map((call) => call[2]);

/** Another device's switch of the type to `criterion`, which moves its version on. */
async function savedElsewhere(db: Database, criterion: 'unusual_stakes' | null): Promise<void> {
  await db
    .update(eventTypes)
    .set({ switchedOffCriterion: criterion, rowVersion: RENDERED + 1 })
    .where(eq(eventTypes.id, TYPE_ID));
}

describe('the switch of a doubtful-case criterion', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  beforeEach(() => {
    requireSession.mockReset();
    requireSession.mockResolvedValue(SESSION);
    refresh.mockClear();
    requestRun.mockReset();
    requestRun.mockResolvedValue({ ok: false, error: { kind: 'inactive_task' } });
    setSwitchedOffCriterion.mockClear();
  });

  it('[CL-TAX-17] [TAX-21] [SEN-37] writes the new value, its history and the journal entry, then asks for the recalculation once it has committed, and renders the screen again', async () => {
    const db = await servedDatabase();
    await insertEventType(db);
    const steps: string[] = [];
    const commit = db.transaction.bind(db);
    vi.spyOn(db, 'transaction').mockImplementation(async (work, config) => {
      const answer = await commit(work, config);
      steps.push('committed');
      return answer;
    });
    requestRun.mockImplementation(async (on, _registry, task) => {
      steps.push(`${task} requested ${on === db ? 'there' : 'elsewhere'}`);
      await Promise.resolve();
      return { ok: false, error: { kind: 'inactive_task' } };
    });

    const state = await switchCriterion(TYPE_ID, FIRST, chosen('unusual_stakes'));

    expect(state).toStrictEqual({ version: 2, outcome: 'saved' });
    expect(steps).toStrictEqual(['committed', 'recalculation requested there']);
    expect(refresh).toHaveBeenCalledOnce();
    await expect(stored(db)).resolves.toMatchObject({
      type: { criterion: 'unusual_stakes', rowVersion: 2 },
      history: [
        {
          kind: 'criterion_switch',
          before: { switchedOffCriterion: null },
          after: { switchedOffCriterion: 'unusual_stakes' },
        },
      ],
      journal: [{ messageKey: 'criterion_switch_changed', typeId: TYPE_ID }],
      jobs: [{ cause: 'parameter_change' }],
    });
  });

  it('[CL-TAX-17] switches the criterion back on when "None" is sent', async () => {
    const db = await servedDatabase();
    await insertEventType(db, { switchedOffCriterion: 'injury_return' });

    const state = await switchCriterion(TYPE_ID, FIRST, chosen(''));

    expect(state).toStrictEqual({ version: 2, outcome: 'saved' });
    expect(runsAsked()).toStrictEqual(['recalculation']);
    await expect(stored(db)).resolves.toMatchObject({
      type: { criterion: null, rowVersion: 2 },
      journal: [{ messageKey: 'criterion_switch_changed' }],
    });
  });

  it('[CL-TAX-17] changes nothing, asks for no run and renders nothing again for the value in force', async () => {
    const db = await servedDatabase();
    await insertEventType(db, { switchedOffCriterion: 'injury_return' });

    const state = await switchCriterion(TYPE_ID, FIRST, chosen('injury_return'));

    expect(state).toStrictEqual({ version: RENDERED, outcome: 'in_force' });
    expect([runsAsked(), refresh.mock.calls]).toStrictEqual([[], []]);
    await expect(stored(db)).resolves.toStrictEqual(unchanged('injury_return'));
  });

  it('[CL-TAX-17] rolls every write back with its transaction, and asks for no run', async () => {
    const db = await servedDatabase();
    await insertEventType(db);
    const actual = setSwitchedOffCriterion.getMockImplementation();
    setSwitchedOffCriterion.mockImplementationOnce(async (tx, typeId, change) => {
      await actual?.(tx, typeId, change);
      throw new Error('The last step failed.');
    });

    await expect(switchCriterion(TYPE_ID, FIRST, chosen('unusual_stakes'))).rejects.toThrow(
      'The last step failed.',
    );

    expect(runsAsked()).toStrictEqual([]);
    await expect(stored(db)).resolves.toStrictEqual(unchanged());
  });

  it.each([
    ['another value', 'injury_return'],
    ['the value in force', 'unusual_stakes'],
  ])(
    '[CL-IHM-18] shows the type as it now stands for a stale save of %s, and saves from the version shown',
    async (_case, value) => {
      const db = await servedDatabase();
      await insertEventType(db);
      await savedElsewhere(db, 'unusual_stakes');

      const refused = await switchCriterion(TYPE_ID, FIRST, chosen(value));

      expect(refused).toStrictEqual({
        version: 2,
        current: expect.arrayContaining([['Criterion switched off', 'Unusual stakes']]) as unknown,
      });
      expect([runsAsked(), refresh.mock.calls]).toStrictEqual([[], []]);
      await expect(stored(db)).resolves.toStrictEqual(unchanged('unusual_stakes', 2));

      const accepted = await switchCriterion(TYPE_ID, refused, chosen('injury_return'));

      expect(accepted).toStrictEqual({ version: 3, outcome: 'saved' });
      await expect(stored(db)).resolves.toMatchObject({
        type: { criterion: 'injury_return', rowVersion: 3 },
      });
    },
  );

  it('[CL-TAX-17] refuses co-occurring cases while their parameter is off, beside the field and writing nothing', async () => {
    const db = await servedDatabase();
    await insertEventType(db);

    const state = await switchCriterion(TYPE_ID, FIRST, chosen('co_occurring'));

    expect(state).toStrictEqual({ version: RENDERED, errors: { [FIELD]: NOT_OFFERED } });
    expect(runsAsked()).toStrictEqual([]);
    await expect(stored(db)).resolves.toStrictEqual(unchanged());
  });

  it('[CL-TAX-17] switches co-occurring cases off while their parameter is on', async () => {
    const db = await servedDatabase();
    await insertEventType(db);
    await setOwnerParam(db, 'sensitivity.coOccurringCasesDoubtful', true);

    const state = await switchCriterion(TYPE_ID, FIRST, chosen('co_occurring'));

    expect(state).toStrictEqual({ version: 2, outcome: 'saved' });
  });

  it('refuses a value that no form sends before anything is read', async () => {
    const db = await servedDatabase();
    await insertEventType(db);
    const read = vi.spyOn(db, 'select');

    const state = await switchCriterion(TYPE_ID, FIRST, chosen('weather'));

    expect(state).toStrictEqual({
      version: RENDERED,
      errors: { [FIELD]: 'Choose one of the values in the list.' },
    });
    expect([read.mock.calls, setSwitchedOffCriterion.mock.calls]).toStrictEqual([[], []]);
    read.mockRestore();
    await expect(stored(db)).resolves.toStrictEqual(unchanged());
  });

  it.each([
    { of: 'a type gone', typeId: 'no-such-type', type: {}, message: GONE },
    {
      of: 'a type withdrawn meanwhile',
      typeId: TYPE_ID,
      type: { status: 'withdrawn', withdrawalReasonKind: 'entered', withdrawalReason: 'Gone.' },
      message:
        'This type is now Withdrawn, so nothing was saved: reload the screen to see it as it stands.',
    } as const,
  ])('[CL-IHM-19] says why nothing was saved for $of', async ({ typeId, type, message }) => {
    const db = await servedDatabase();
    await insertEventType(db, type);

    const state = await switchCriterion(typeId, FIRST, chosen('unusual_stakes'));

    expect(state).toStrictEqual({ version: RENDERED, message });
    expect(runsAsked()).toStrictEqual([]);
    await expect(stored(db)).resolves.toStrictEqual(unchanged());
  });

  it('answers a bound argument that no screen gives as a type gone, writing nothing', async () => {
    const db = await servedDatabase();
    await insertEventType(db);

    const state = await switchCriterion(7, FIRST, chosen('unusual_stakes'));

    expect(state).toStrictEqual({ version: 0, message: GONE });
    await expect(stored(db)).resolves.toStrictEqual(unchanged());
  });

  it('[TRV-58] sends a device without a session back to the screen, which asks it to log in, and writes nothing', async () => {
    const db = await servedDatabase();
    await insertEventType(db);
    requireSession.mockResolvedValue({ ok: false, error: { kind: 'log-in' } });

    await expect(switchCriterion(TYPE_ID, FIRST, chosen('unusual_stakes'))).rejects.toHaveProperty(
      'digest',
      'NEXT_REDIRECT;replace;/types/media-storm/edit;307;',
    );

    expect(requireSession).toHaveBeenCalledWith('/types/media-storm/edit');
    await expect(stored(db)).resolves.toStrictEqual(unchanged());
  });
});
