import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  createTestDatabase,
  events,
  eventTypes,
  serveTestDatabase,
  typeSheetVersions,
} from '@/lib/db';
import { err } from '@/lib/result';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertPlayer,
  insertRequest,
  MEDIA_STORM,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import type { ReviewState } from './actions';
import type { Database } from '@/lib/db';
import type { EventRow } from '@/lib/events';
import type { requestRun as RequestRun } from '@/lib/scheduler';
import type {
  deleteSentMessagesAbout as DeleteSentMessagesAbout,
  eraseEventWithScope as EraseEventWithScope,
  SentMessagesDeleted,
} from '@/lib/withdrawal';

// The doubles, the same functions in every copy of the modules that a test loads afresh. The
// Telegram step and the erasure are the real ones of `actual`, watched: a test that needs
// another answer gives it for one call, so that the restarts always end.
const harness = vi.hoisted(() => {
  const actual: {
    deleteSentMessagesAbout?: typeof DeleteSentMessagesAbout;
    eraseEventWithScope?: typeof EraseEventWithScope;
  } = {};
  return {
    actual,
    requireSession: vi.fn(),
    refresh: vi.fn(),
    requestRun: vi.fn<typeof RequestRun>(),
    deleteSentMessagesAbout: vi.fn<typeof DeleteSentMessagesAbout>(),
    eraseEventWithScope: vi.fn<typeof EraseEventWithScope>(),
  };
});
vi.mock(import('@/lib/auth'), async (importOriginal) => ({
  ...(await importOriginal()),
  requireSession: harness.requireSession,
}));
vi.mock(import('next/cache'), async (importOriginal) => ({
  ...(await importOriginal()),
  refresh: harness.refresh,
}));
// The request of a run is watched, never made: it would start a pass after the response.
vi.mock(import('@/lib/scheduler'), async (importOriginal) => ({
  ...(await importOriginal()),
  requestRun: harness.requestRun,
}));
vi.mock(import('@/lib/withdrawal'), async (importOriginal) => {
  const original = await importOriginal();
  harness.actual.deleteSentMessagesAbout = original.deleteSentMessagesAbout;
  harness.actual.eraseEventWithScope = original.eraseEventWithScope;
  return {
    ...original,
    deleteSentMessagesAbout: harness.deleteSentMessagesAbout,
    eraseEventWithScope: harness.eraseEventWithScope,
  };
});

// Thursday 26 November 2026, 11:00 Paris time.
const AT = toEpochMs(Date.UTC(2026, 10, 26, 10, 0));
const SENT_AT = toEpochMs(Date.UTC(2026, 10, 26, 9, 0));
const SESSION = {
  ok: true,
  value: { id: 4, device: 'Phone', openedAt: AT, passwordStatus: 'chosen' },
} as const;
const FEUD = 'locker-room-feud';
const SPLIT = 'trade-saga';
const LOCAL = 'local-trade-saga';
const IDLE: ReviewState = { status: 'idle' };
const SAVED: ReviewState = { status: 'succeeded', message: 'The choice is saved.' };
const NOT_SAVED: ReviewState = {
  status: 'failed',
  message: 'The choice cannot be saved right now: try again in a few minutes.',
  fieldErrors: {},
};

// The first step reads one sent message and deletes it.
const ONE_DELETED: SentMessagesDeleted = {
  sentMessageIds: [11],
  outcome: { deletedCount: 1, refused: [], unreachable: [] },
};
// The step run again reads the message sent meanwhile too, and Telegram refuses one message.
const TWO_DELETED_ONE_REFUSED: SentMessagesDeleted = {
  sentMessageIds: [11, 12],
  outcome: { deletedCount: 2, refused: [{ sentAt: SENT_AT, isDigest: false }], unreachable: [] },
};

/** An event to requalify, of the media storm, or to distribute, of the split type. */
const TO_REQUALIFY = { mark: 'to_requalify', typeId: MEDIA_STORM } as const;
const TO_DISTRIBUTE = { mark: 'to_distribute', typeId: SPLIT } as const;

/** What a saved choice that erases the event, one that keeps it and a refused one leave. */
const ERASED = { mark: 'gone', erased: 1, runs: ['recalculation'], refreshes: 1 };
const KEPT = { mark: null, erased: 0, runs: ['recalculation'], refreshes: 1 };
const UNTOUCHED = { mark: 'to_requalify', erased: 0, runs: [], refreshes: 0 };

/** A form of a choice: the choice and its target type, when given. */
function choiceOf(choice: string, target?: string): FormData {
  const formData = new FormData();
  formData.set('choice', choice);
  if (target !== undefined) {
    formData.set('target', target);
  }
  return formData;
}

/** The erasures asked, without their transaction, which a failed assertion would print whole. */
const erasuresAsked = () =>
  harness.eraseEventWithScope.mock.calls.map(([, eventId, variant]) => ({ eventId, variant }));

/** The Telegram steps and the erasures in the order of their calls, each erasure with its identifiers. */
function callsInOrder(): readonly unknown[] {
  const { deleteSentMessagesAbout, eraseEventWithScope } = harness;
  const calls = new Map<number, unknown>();
  for (const order of deleteSentMessagesAbout.mock.invocationCallOrder) {
    calls.set(order, 'step');
  }
  for (const [index, order] of eraseEventWithScope.mock.invocationCallOrder.entries()) {
    calls.set(order, eraseEventWithScope.mock.calls[index]?.[2]);
  }
  return [...calls].toSorted(([a], [b]) => a - b).map(([, call]) => call);
}

/** The action, loaded afresh for `lot`, the active lot, over the watched real operations. */
async function load(lot: '1' | '2') {
  vi.resetModules();
  vi.stubEnv('EGOSCOPE_LOT', lot);
  const { reviewEvent } = await import('./actions');
  const { deleteSentMessagesAbout, eraseEventWithScope } = harness.actual;
  if (deleteSentMessagesAbout === undefined || eraseEventWithScope === undefined) {
    throw new Error('The action does not load the withdrawal.');
  }
  harness.deleteSentMessagesAbout.mockImplementation(deleteSentMessagesAbout);
  harness.eraseEventWithScope.mockImplementation(eraseEventWithScope);
  return async (event: EventRow, form: FormData): Promise<ReviewState> =>
    reviewEvent(
      { typeId: event.eventTypeId, eventId: event.id, expectedVersion: event.rowVersion },
      IDLE,
      form,
    );
}

describe('the settlement of an event to review', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let playerId: string;
  let originImportId: number;

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(AT)));
    const database = await createTestDatabase();
    onTestFinished(database.close);
    onTestFinished(serveTestDatabase(database));
    db = database.db;
    harness.requireSession.mockReset().mockResolvedValue(SESSION);
    harness.refresh.mockReset();
    harness.requestRun.mockReset().mockResolvedValue({ ok: true, deferred: false });
    harness.deleteSentMessagesAbout.mockReset();
    harness.eraseEventWithScope.mockReset();
    await insertEventType(db);
    await insertEventType(db, { id: FEUD, name: 'Locker room feud' });
    await insertEventType(db, {
      id: SPLIT,
      name: 'Trade saga',
      status: 'withdrawn',
      withdrawalReasonKind: 'split_into',
    });
    await insertEventType(db, { id: LOCAL, name: 'Local trade saga', splitFromTypeId: SPLIT });
    const player = await insertPlayer(db);
    playerId = player.id;
    const request = await insertRequest(db, { playerId });
    const imported = await insertImport(db, { request });
    originImportId = imported.id;
  }, DATABASE_TEST_TIMEOUT_MS);

  /** A historical event of the player, of `typeId`, marked `mark`. */
  const markedEvent = async ({
    mark,
    typeId,
  }: Readonly<{ mark: EventRow['typeLinkMark']; typeId: string }>): Promise<EventRow> =>
    insertHistoricalEvent(db, {
      playerId,
      originImportId,
      overrides: { eventTypeId: typeId, sheetEventTypeId: typeId, typeLinkMark: mark },
    });

  /** The mark of the event `id` as the database holds it, or `'gone'` once erased. */
  async function markOf(id: number): Promise<EventRow['typeLinkMark'] | 'gone'> {
    const [found] = await db
      .select({ mark: events.typeLinkMark })
      .from(events)
      .where(eq(events.id, id));
    return found === undefined ? 'gone' : found.mark;
  }

  /** The erased events counted on the version in force of `typeId` (TAX-26). */
  async function erasedCount(typeId: string): Promise<number | undefined> {
    const [version] = await db
      .select({ erased: typeSheetVersions.erasedCount })
      .from(typeSheetVersions)
      .innerJoin(eventTypes, eq(eventTypes.id, typeSheetVersions.eventTypeId))
      .where(eq(typeSheetVersions.eventTypeId, typeId));
    return version?.erased;
  }

  /** The steps asked, each with whether it was given the test's database, never the database itself. */
  const stepsAsked = () =>
    harness.deleteSentMessagesAbout.mock.calls.map(([given, eventId]) => ({
      ofTheDatabase: given === db,
      eventId,
    }));

  /**
   * What a choice on `event` leaves: its mark, the erasures counted on its type, the tasks
   * whose run was asked and how many times the list was read again.
   */
  const traceOf = async (event: EventRow) => ({
    mark: await markOf(event.id),
    erased: await erasedCount(event.eventTypeId),
    runs: harness.requestRun.mock.calls.map((call) => call[2]),
    refreshes: harness.refresh.mock.calls.length,
  });

  it('[TAX-25] [CL-TEL-09] [CL-DSN-13] deletes the sent messages about an event that does not conform, then erases it with their identifiers, and gives the outcome', async () => {
    const send = await load('2');
    const event = await markedEvent(TO_REQUALIFY);
    harness.deleteSentMessagesAbout.mockResolvedValueOnce(ONE_DELETED);

    await expect(send(event, choiceOf('non_conforming'))).resolves.toStrictEqual({
      status: 'succeeded',
      message: 'The choice is saved.',
      telegram: { deletedCount: 1, refused: [], unreachable: [] },
    });

    await expect(traceOf(event)).resolves.toStrictEqual(ERASED);
    expect(stepsAsked()).toStrictEqual([{ ofTheDatabase: true, eventId: event.id }]);
    expect(erasuresAsked()).toStrictEqual([
      { eventId: event.id, variant: { kind: 'requalification_erasure', sentMessageIds: [11] } },
    ]);
  });

  it('[TAX-29] [CL-TEL-09] [CL-DSN-13] deletes the sent messages about an event that fits none of the types of a split, then erases it with their identifiers, and gives the outcome', async () => {
    const send = await load('2');
    const event = await markedEvent(TO_DISTRIBUTE);
    harness.deleteSentMessagesAbout.mockResolvedValueOnce(ONE_DELETED);

    await expect(send(event, choiceOf('fits_none'))).resolves.toStrictEqual({
      status: 'succeeded',
      message: 'The choice is saved.',
      telegram: { deletedCount: 1, refused: [], unreachable: [] },
    });

    await expect(traceOf(event)).resolves.toStrictEqual(ERASED);
    expect(stepsAsked()).toStrictEqual([{ ofTheDatabase: true, eventId: event.id }]);
    expect(erasuresAsked()).toStrictEqual([
      { eventId: event.id, variant: { kind: 'split_erasure', sentMessageIds: [11] } },
    ]);
  });

  it('[CL-TEL-09] [CL-TAX-09] starts again at the Telegram step when a message was sent meanwhile, counts one erasure and gives the last outcome alone', async () => {
    const send = await load('2');
    const event = await markedEvent(TO_REQUALIFY);
    harness.deleteSentMessagesAbout
      .mockResolvedValueOnce(ONE_DELETED)
      .mockResolvedValueOnce(TWO_DELETED_ONE_REFUSED);
    harness.eraseEventWithScope.mockResolvedValueOnce(err({ kind: 'unread_sent_message' }));

    await expect(send(event, choiceOf('non_conforming'))).resolves.toStrictEqual({
      status: 'succeeded',
      message: 'The choice is saved.',
      telegram: {
        deletedCount: 2,
        refused: [{ sentAt: SENT_AT, isDigest: false }],
        unreachable: [],
      },
    });

    expect(callsInOrder()).toStrictEqual([
      'step',
      { kind: 'requalification_erasure', sentMessageIds: [11] },
      'step',
      { kind: 'requalification_erasure', sentMessageIds: [11, 12] },
    ]);
    await expect(traceOf(event)).resolves.toStrictEqual(ERASED);
  });

  it('[CL-TEL-09] runs each Telegram step outside any transaction, while the event is still marked', async () => {
    const send = await load('2');
    const event = await markedEvent(TO_REQUALIFY);
    const seen: string[] = [];
    let isOpen = false;
    const begin = db.transaction.bind(db);
    vi.spyOn(db, 'transaction').mockImplementation(async (work, config) => {
      seen.push('transaction opened');
      isOpen = true;
      try {
        return await begin(work, config);
      } finally {
        isOpen = false;
        seen.push('transaction over');
      }
    });
    const step = async (): Promise<SentMessagesDeleted> => {
      // The one connection of the database would wait for ever for a transaction left open.
      seen.push(isOpen ? 'step in a transaction' : `step, event ${String(await markOf(event.id))}`);
      return ONE_DELETED;
    };
    harness.deleteSentMessagesAbout.mockImplementationOnce(step).mockImplementationOnce(step);
    harness.eraseEventWithScope.mockResolvedValueOnce(err({ kind: 'unread_sent_message' }));

    await send(event, choiceOf('non_conforming'));

    expect(seen).toStrictEqual([
      'step, event to_requalify',
      'transaction opened',
      'transaction over',
      'step, event to_requalify',
      'transaction opened',
      'transaction over',
    ]);
  });

  it('[CL-TEL-09] [CL-IHM-18] runs the Telegram step before a stale choice is judged, which then erases nothing', async () => {
    const send = await load('2');
    const event = await markedEvent(TO_REQUALIFY);
    await db
      .update(events)
      .set({ rowVersion: event.rowVersion + 1 })
      .where(eq(events.id, event.id));
    // The operation refuses a stale choice at every turn: a second step ends a loop that
    // would start again on that refusal, so that the test fails instead of running for ever.
    harness.deleteSentMessagesAbout
      .mockResolvedValueOnce(ONE_DELETED)
      .mockRejectedValueOnce(new Error('A second Telegram step.'));

    const state = await send(event, choiceOf('non_conforming'));

    expect(state).toMatchObject({
      status: 'changed_elsewhere',
      current: { version: event.rowVersion + 1, mark: 'to_requalify' },
    });
    expect(state).not.toHaveProperty('telegram');
    expect(stepsAsked()).toStrictEqual([{ ofTheDatabase: true, eventId: event.id }]);
    expect(erasuresAsked()).toStrictEqual([]);
    await expect(traceOf(event)).resolves.toStrictEqual(UNTOUCHED);
  });

  it.each([
    { choice: 'conforms', target: undefined },
    { choice: 'reassigned', target: FEUD },
  ])(
    '[TAX-25] [CL-TEL-09] deletes no message about an event to requalify that the choice keeps ($choice), in Lot 2',
    async ({ choice, target }) => {
      const send = await load('2');
      const event = await markedEvent(TO_REQUALIFY);

      await expect(send(event, choiceOf(choice, target))).resolves.toStrictEqual(SAVED);

      expect(callsInOrder()).toStrictEqual([]);
      await expect(traceOf(event)).resolves.toStrictEqual(KEPT);
    },
  );

  it('[TAX-29] [CL-TEL-09] deletes no message about an event given one of the types of the split, in Lot 2', async () => {
    const send = await load('2');
    const event = await markedEvent(TO_DISTRIBUTE);

    await expect(send(event, choiceOf('distributed', LOCAL))).resolves.toStrictEqual(SAVED);

    expect(callsInOrder()).toStrictEqual([]);
    await expect(traceOf(event)).resolves.toStrictEqual(KEPT);
  });

  it.each([
    { choice: 'non_conforming', marked: TO_REQUALIFY, kind: 'requalification_erasure' },
    { choice: 'fits_none', marked: TO_DISTRIBUTE, kind: 'split_erasure' },
  ])(
    '[CL-TAX-09] erases an event without a Telegram step nor an outcome in Lot 1 ($choice)',
    async ({ choice, marked, kind }) => {
      const send = await load('1');
      const event = await markedEvent(marked);

      await expect(send(event, choiceOf(choice))).resolves.toStrictEqual(SAVED);

      expect(callsInOrder()).toStrictEqual([{ kind, sentMessageIds: [] }]);
      await expect(traceOf(event)).resolves.toStrictEqual(ERASED);
    },
  );

  it('[CL-TAX-09] does not start again in Lot 1, where the choice is rolled back and cannot be saved', async () => {
    const send = await load('1');
    const event = await markedEvent(TO_REQUALIFY);
    harness.eraseEventWithScope.mockResolvedValueOnce(err({ kind: 'unread_sent_message' }));

    await expect(send(event, choiceOf('non_conforming'))).resolves.toStrictEqual(NOT_SAVED);

    expect(callsInOrder()).toStrictEqual([{ kind: 'requalification_erasure', sentMessageIds: [] }]);
    await expect(traceOf(event)).resolves.toStrictEqual(UNTOUCHED);
  });

  it('[CL-TAX-09] [CL-TEL-09] rolls the choice back without starting again when the erasure finds the event gone', async () => {
    const send = await load('2');
    const event = await markedEvent(TO_REQUALIFY);
    harness.deleteSentMessagesAbout.mockResolvedValueOnce(ONE_DELETED);
    harness.eraseEventWithScope.mockResolvedValueOnce(err({ kind: 'no_longer_exists' }));

    await expect(send(event, choiceOf('non_conforming'))).resolves.toStrictEqual({
      status: 'failed',
      message: 'This event no longer exists: it was erased meanwhile, so it needs no choice.',
      fieldErrors: {},
    });

    expect(callsInOrder()).toStrictEqual([
      'step',
      { kind: 'requalification_erasure', sentMessageIds: [11] },
    ]);
    await expect(traceOf(event)).resolves.toStrictEqual(UNTOUCHED);
  });
});
