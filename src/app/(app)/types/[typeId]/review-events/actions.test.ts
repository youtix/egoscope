import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  cases,
  createTestDatabase,
  events,
  eventTypes,
  recalculationJobs,
  tallyExits,
  typeSheetVersions,
} from '@/lib/db';
import { withdrawnEventCount } from '@/lib/events';
import { err } from '@/lib/result';
import {
  BIRTHDAY,
  DATABASE_TEST_TIMEOUT_MS,
  insertCalendarType,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertPlayer,
  insertRequest,
  MEDIA_STORM,
  setOwnerParam,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { reviewEvent } from './actions';

import type { ReviewState, ReviewTarget } from './actions';
import type { Database, getDb as GetDb } from '@/lib/db';
import type { EventRow } from '@/lib/events';
import type { requestRun as RequestRun } from '@/lib/scheduler';
import type { eraseEventWithScope as EraseEventWithScope } from '@/lib/withdrawal';

const { requireSession, refresh, requestRun, eraseEventWithScope, getDb } = vi.hoisted(() => ({
  requireSession: vi.fn(),
  refresh: vi.fn(),
  requestRun: vi.fn<typeof RequestRun>(),
  eraseEventWithScope: vi.fn<typeof EraseEventWithScope>(),
  getDb: vi.fn<typeof GetDb>(),
}));
vi.mock(import('@/lib/auth'), async (importOriginal) => ({
  ...(await importOriginal()),
  requireSession,
}));
vi.mock(import('next/cache'), async (importOriginal) => ({
  ...(await importOriginal()),
  refresh,
}));
// The request of a run is watched, never made: it would start a pass after the response.
vi.mock(import('@/lib/scheduler'), async (importOriginal) => ({
  ...(await importOriginal()),
  requestRun,
}));
// The real erasure, watched, which one test makes refuse and another throw.
vi.mock(import('@/lib/withdrawal'), async (importOriginal) => {
  const actual = await importOriginal();
  eraseEventWithScope.mockImplementation(actual.eraseEventWithScope);
  return { ...actual, eraseEventWithScope };
});
// The real `getDb()`, watched, which one test makes fail: `transaction()` opens its own.
vi.mock(import('@/lib/db'), async (importOriginal) => {
  const actual = await importOriginal();
  getDb.mockImplementation(actual.getDb);
  return { ...actual, getDb };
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

// The key under which `@/lib/db` keeps the process database, which `transaction()` opens:
// each test puts its own database there, and Vitest takes it away before the next test.
const OPENED_DATABASES = Symbol.for('egoscope.db.opened-databases');
// Thursday 26 November 2026, 11:00 Paris time.
const AT = toEpochMs(Date.UTC(2026, 10, 26, 10, 0));
const SESSION = {
  ok: true,
  value: { id: 4, device: 'Phone', openedAt: AT, passwordStatus: 'chosen' },
} as const;
const FEUD = 'locker-room-feud';
const SPLIT = 'trade-saga';
const LOCAL = 'local-trade-saga';
const TATTOO = 'tattoo-reveal';
const NEW_VERSION = 2;
const MISSING_EVENT_ID = 999_999;
// Wednesday 18 November 2026, 00:30 UTC: the evening of Tuesday 17 in New York.
const INSTANT = new Date(Date.UTC(2026, 10, 18, 0, 30));
// A version of a sheet that no choice was counted on (TAX-26).
const NO_COUNT = { conforming: 0, reassigned: 0, erased: 0 };
const IDLE: ReviewState = { status: 'idle' };
const SAVED: ReviewState = { status: 'succeeded', message: 'The choice is saved.' };
const CHANGED_ELSEWHERE =
  'This changed on another device or in a scheduled task. Your input is kept below: compare it with the current version, then save again.';
const UNAVAILABLE = 'The choice cannot be saved right now: try again in a few minutes.';
const EVENT_GONE = 'This event no longer exists: it was erased meanwhile, so it needs no choice.';
const ALREADY_SETTLED = 'This event is already settled: read it to see the type it now has.';

// An event of the media storm to requalify, for a choice that is refused.
const OF_A_STORM = { mark: 'to_requalify', typeId: MEDIA_STORM } as const;

/** A form of a choice: the choice and its target type, when given. */
function choiceOf(choice: string, target?: string): FormData {
  const formData = new FormData();
  formData.set('choice', choice);
  if (target !== undefined) {
    formData.set('target', target);
  }
  return formData;
}

/** A refusal on the whole form, with no field to fix. */
const refusedWith = (message: string): ReviewState => ({
  status: 'failed',
  message,
  fieldErrors: {},
});

/** A refusal of one field. */
const fieldRefused = (field: string, message: string): ReviewState => ({
  status: 'failed',
  message,
  fieldErrors: { [field]: [message] },
});

/**
 * The tasks whose run was asked, each with whether it was asked of `db`: never the calls
 * themselves, whose database a failed assertion would print, hundreds of megabytes of it.
 */
function runsAsked(db: Database): readonly Readonly<{ ofTheDatabase: boolean; task: string }>[] {
  return requestRun.mock.calls.map((call) => ({ ofTheDatabase: call[0] === db, task: call[2] }));
}

/** The erasures asked, without their transaction, which a failed assertion would print whole. */
const erasuresAsked = () =>
  eraseEventWithScope.mock.calls.map(([, eventId, variant]) => ({ eventId, variant }));

/** Expects nothing asked after a refusal: no run, no new read of the list. */
function expectNothingAsked(): void {
  expect(requestRun.mock.calls.map((call) => call[2])).toStrictEqual([]);
  expect(refresh).not.toHaveBeenCalled();
}

describe('the choice on an event to review', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let playerId: string;
  let originImportId: number;

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(AT)));
    const database = await createTestDatabase();
    onTestFinished(database.close);
    db = database.db;
    // `getDb()` and `transaction()` read the database alone from an opened entry.
    vi.stubGlobal(OPENED_DATABASES, new Map([['pglite', Promise.resolve({ db })]]));
    eraseEventWithScope.mockClear();
    requireSession.mockReset();
    requireSession.mockResolvedValue(SESSION);
    refresh.mockReset();
    requestRun.mockReset();
    requestRun.mockResolvedValue({ ok: true, deferred: false });
    await insertEventType(db);
    await db.insert(typeSheetVersions).values({
      eventTypeId: MEDIA_STORM,
      versionNumber: NEW_VERSION,
      kind: 'substantive_change',
      substantiveScope: 'narrows',
      content: { name: 'Media storm' },
    });
    await db
      .update(eventTypes)
      .set({ currentVersionNumber: NEW_VERSION })
      .where(eq(eventTypes.id, MEDIA_STORM));
    await insertEventType(db, { id: FEUD, name: 'Locker room feud' });
    const player = await insertPlayer(db);
    playerId = player.id;
    const request = await insertRequest(db, { playerId });
    const imported = await insertImport(db, { request });
    originImportId = imported.id;
  }, DATABASE_TEST_TIMEOUT_MS);

  /** A historical event of the player in a case of its own, of `typeId` under its version 1, marked `mark`. */
  async function markedEvent(
    mark: EventRow['typeLinkMark'],
    typeId: string = MEDIA_STORM,
  ): Promise<EventRow> {
    const [written] = await db
      .insert(cases)
      .values({
        playerId,
        eventTypeId: typeId,
        origin: 'historical',
        status: 'not_measurable',
        statusReason: 'no_game_within_window',
        referenceInstantAt: new Date(AT),
        referenceInstantOrigin: 'date_only',
      })
      .returning({ id: cases.id });
    return insertHistoricalEvent(db, {
      playerId,
      originImportId,
      overrides: {
        eventTypeId: typeId,
        sheetEventTypeId: typeId,
        typeLinkMark: mark,
        caseId: written?.id ?? null,
        description: 'Every outlet writes about his trade request.',
      },
    });
  }

  /** The split type, withdrawn as split into the local saga, validated. */
  async function splitType(): Promise<void> {
    await insertEventType(db, {
      id: SPLIT,
      name: 'Trade saga',
      status: 'withdrawn',
      withdrawalReasonKind: 'split_into',
    });
    await insertEventType(db, { id: LOCAL, name: 'Local trade saga', splitFromTypeId: SPLIT });
  }

  /** The target of `event` on the list of `typeId`, at its version. */
  const targetOf = (event: EventRow, typeId: string = MEDIA_STORM): ReviewTarget => ({
    typeId,
    eventId: event.id,
    expectedVersion: event.rowVersion,
  });

  /** The answer to `form`, sent for `event` from the list of `typeId`. */
  const send = async (event: EventRow, form: FormData, typeId?: string): Promise<ReviewState> =>
    reviewEvent(targetOf(event, typeId), IDLE, form);

  /** The event `id` as the database holds it, or undefined once erased. */
  async function storedEvent(id: number) {
    const [found] = await db
      .select({ type: events.eventTypeId, mark: events.typeLinkMark })
      .from(events)
      .where(eq(events.id, id));
    return found;
  }

  /** The four counts of each version of `typeId`, first to last (TAX-26). */
  const countsOf = async (typeId: string) =>
    db
      .select({
        conforming: typeSheetVersions.requalifiedConformingCount,
        reassigned: typeSheetVersions.reassignedCount,
        erased: typeSheetVersions.erasedCount,
      })
      .from(typeSheetVersions)
      .where(eq(typeSheetVersions.eventTypeId, typeId))
      .orderBy(asc(typeSheetVersions.versionNumber));

  /** What an erasure leaves of its event, by its tally exits, its jobs and the withdrawn counter. */
  async function erasureTrace() {
    const { scope, playerIds, eventTypeIds } = recalculationJobs;
    return {
      exits: await db
        .select({
          playerId: tallyExits.playerId,
          type: tallyExits.eventTypeId,
          reason: tallyExits.exitReason,
        })
        .from(tallyExits),
      jobs: await db
        .select({ scope, playerIds, eventTypeIds })
        .from(recalculationJobs)
        .where(eq(scope, 'event_or_case_change')),
      counter: await withdrawnEventCount(db),
    };
  }

  /** Expects the recalculation asked once, in this request, of the test's database (CL-SEN-16). */
  function expectRecalculationAsked(): void {
    expect(runsAsked(db)).toStrictEqual([{ ofTheDatabase: true, task: 'recalculation' }]);
    expect(refresh).toHaveBeenCalledOnce();
  }

  /** Expects the event of a media storm still to requalify, no choice counted and nothing asked. */
  async function expectUntouched(event: EventRow): Promise<void> {
    await expect(storedEvent(event.id)).resolves.toStrictEqual({
      type: MEDIA_STORM,
      mark: 'to_requalify',
    });
    await expect(countsOf(MEDIA_STORM)).resolves.toStrictEqual([NO_COUNT, NO_COUNT]);
    expectNothingAsked();
  }

  it('[TAX-25] [TAX-26] [TRV-58] keeps an event that conforms, counts it on the version in force and asks the recalculation', async () => {
    const event = await markedEvent('to_requalify');

    await expect(send(event, choiceOf('conforms'))).resolves.toStrictEqual(SAVED);

    expect(requireSession).toHaveBeenCalledWith('/types/media-storm/review-events');
    await expect(storedEvent(event.id)).resolves.toStrictEqual({ type: MEDIA_STORM, mark: null });
    await expect(countsOf(MEDIA_STORM)).resolves.toStrictEqual([
      NO_COUNT,
      { ...NO_COUNT, conforming: 1 },
    ]);
    expectRecalculationAsked();
  });

  it('[TAX-25] [TAX-26] gives an event another validated type, counted on the version in force', async () => {
    const event = await markedEvent('to_requalify');

    await expect(send(event, choiceOf('reassigned', FEUD))).resolves.toStrictEqual(SAVED);

    await expect(storedEvent(event.id)).resolves.toStrictEqual({ type: FEUD, mark: null });
    await expect(countsOf(MEDIA_STORM)).resolves.toStrictEqual([
      NO_COUNT,
      { ...NO_COUNT, reassigned: 1 },
    ]);
    expectRecalculationAsked();
  });

  it('[TAX-25] [TAX-26] [CL-TAX-09] [DSN-27] erases an event that does not conform, with its tally exit and the job of its cases, counted on the version and never as a withdrawal', async () => {
    const event = await markedEvent('to_requalify');

    await expect(send(event, choiceOf('non_conforming'))).resolves.toStrictEqual(SAVED);

    await expect(storedEvent(event.id)).resolves.toBeUndefined();
    await expect(countsOf(MEDIA_STORM)).resolves.toStrictEqual([
      NO_COUNT,
      { ...NO_COUNT, erased: 1 },
    ]);
    await expect(erasureTrace()).resolves.toStrictEqual({
      exits: [{ playerId, type: MEDIA_STORM, reason: 'erased' }],
      jobs: [{ scope: 'event_or_case_change', playerIds: [playerId], eventTypeIds: [MEDIA_STORM] }],
      counter: 0,
    });
    expect(erasuresAsked()).toStrictEqual([
      { eventId: event.id, variant: { kind: 'requalification_erasure', sentMessageIds: [] } },
    ]);
    expectRecalculationAsked();
  });

  it('[TAX-29] [CL-TAX-22] gives an event of a split type one of the types of the split, counted nowhere', async () => {
    await splitType();
    const event = await markedEvent('to_distribute', SPLIT);

    await expect(send(event, choiceOf('distributed', LOCAL), SPLIT)).resolves.toStrictEqual(SAVED);

    expect(requireSession).toHaveBeenCalledWith('/types/trade-saga/review-events');
    await expect(storedEvent(event.id)).resolves.toStrictEqual({ type: LOCAL, mark: null });
    await expect(countsOf(SPLIT)).resolves.toStrictEqual([NO_COUNT]);
    expectRecalculationAsked();
  });

  it('[TAX-29] [TAX-26] [CL-TAX-09] erases an event of a split type that fits none of its types, counted on the last version of the split type', async () => {
    await splitType();
    const event = await markedEvent('to_distribute', SPLIT);

    await expect(send(event, choiceOf('fits_none'), SPLIT)).resolves.toStrictEqual(SAVED);

    await expect(storedEvent(event.id)).resolves.toBeUndefined();
    await expect(countsOf(SPLIT)).resolves.toStrictEqual([{ ...NO_COUNT, erased: 1 }]);
    await expect(erasureTrace()).resolves.toStrictEqual({
      exits: [{ playerId, type: SPLIT, reason: 'erased' }],
      jobs: [{ scope: 'event_or_case_change', playerIds: [playerId], eventTypeIds: [SPLIT] }],
      counter: 0,
    });
    expect(erasuresAsked()).toStrictEqual([
      { eventId: event.id, variant: { kind: 'split_erasure', sentMessageIds: [] } },
    ]);
    expectRecalculationAsked();
  });

  it.each([
    {
      kind: 'own_type',
      ...OF_A_STORM,
      form: choiceOf('reassigned', MEDIA_STORM),
      message: 'Choose a validated type other than the type of the event.',
    },
    {
      kind: 'calendar_derived_type',
      ...OF_A_STORM,
      form: choiceOf('reassigned', BIRTHDAY),
      message: 'A calendar-derived type takes no event by hand: choose a research type.',
    },
    {
      kind: 'type_not_validated',
      ...OF_A_STORM,
      form: choiceOf('reassigned', TATTOO),
      message: 'This type is no longer validated: choose another one.',
    },
    {
      kind: 'not_among_split_types',
      mark: 'to_distribute',
      typeId: SPLIT,
      form: choiceOf('distributed', FEUD),
      message: 'Choose one of the types that this type was split into.',
    },
  ] as const)(
    '[TAX-25] [TAX-29] [CL-TAX-20] refuses a target that the choice cannot take ($kind) beside the field, and changes nothing',
    async ({ mark, typeId, form, message }) => {
      await splitType();
      await insertCalendarType(db);
      await insertEventType(db, { id: TATTOO, name: 'Tattoo reveal', status: 'proposed' });
      const event = await markedEvent(mark, typeId);

      await expect(send(event, form, typeId)).resolves.toStrictEqual(
        fieldRefused('target', message),
      );

      await expect(storedEvent(event.id)).resolves.toMatchObject({ type: typeId });
      expectNothingAsked();
    },
  );

  it('[CL-IHM-18] answers a stale version with the event as it now stands, and changes nothing', async () => {
    const event = await markedEvent('to_requalify');
    await db
      .update(events)
      .set({ rowVersion: event.rowVersion + 1 })
      .where(eq(events.id, event.id));

    await expect(send(event, choiceOf('non_conforming'))).resolves.toStrictEqual({
      status: 'changed_elsewhere',
      message: CHANGED_ELSEWHERE,
      current: {
        version: event.rowVersion + 1,
        mark: 'to_requalify',
        typeId: MEDIA_STORM,
        typeName: 'Media storm',
        listHref: '/types/media-storm/review-events',
        referenceDate: 'Wed 20 Nov 2024',
        sheetVersion: '1',
        description: 'Every outlet writes about his trade request.',
      },
    });
    await expectUntouched(event);
  });

  it('[CL-IHM-18] answers a choice made on another device meanwhile with the event settled under its new type, and changes nothing', async () => {
    const event = await markedEvent('to_requalify');
    await send(event, choiceOf('reassigned', FEUD));

    await expect(send(event, choiceOf('non_conforming'))).resolves.toMatchObject({
      status: 'changed_elsewhere',
      current: { mark: null, typeId: FEUD, typeName: 'Locker room feud' },
    });
    await expect(storedEvent(event.id)).resolves.toStrictEqual({ type: FEUD, mark: null });
    expect(erasuresAsked()).toStrictEqual([]);
  });

  it('[CL-IHM-18] [CL-IHM-04] [CL-TAX-08] writes the event as it now stands in the zone of the display, with the type of its sheet', async () => {
    await setOwnerParam(db, 'display.timeZone', 'America/New_York');
    const event = await markedEvent('to_requalify');
    await db
      .update(events)
      .set({
        rowVersion: event.rowVersion + 1,
        referenceAt: INSTANT,
        referenceOffsetMinutes: 60,
        referenceDatePrecision: 'exact',
        sheetEventTypeId: FEUD,
      })
      .where(eq(events.id, event.id));

    await expect(send(event, choiceOf('conforms'))).resolves.toMatchObject({
      status: 'changed_elsewhere',
      current: {
        referenceDate: 'Tue 17 Nov 2026, 19:30',
        sheetVersion: '1, sheet of Locker room feud',
      },
    });
  });

  it('[TAX-25] says that an event already settled or gone needs no choice', async () => {
    const settled = await markedEvent(null);

    await expect(send(settled, choiceOf('conforms'))).resolves.toStrictEqual(
      refusedWith(ALREADY_SETTLED),
    );
    await expect(
      send({ ...settled, id: MISSING_EVENT_ID }, choiceOf('conforms')),
    ).resolves.toStrictEqual(refusedWith(EVENT_GONE));
    expectNothingAsked();
  });

  it('[TAX-25] refuses a form without a choice or without its target beside the field, before any read', async () => {
    const event = await markedEvent('to_requalify');

    await expect(send(event, new FormData())).resolves.toStrictEqual(
      fieldRefused(
        'choice',
        'Choose whether the event conforms or goes to another validated type.',
      ),
    );
    await expect(send(event, choiceOf('reassigned'))).resolves.toStrictEqual(
      fieldRefused('target', 'Choose the type that the event goes to.'),
    );
    await expect(send(event, choiceOf('kept'))).resolves.toStrictEqual(
      fieldRefused('choice', 'Choose one of the values in the list.'),
    );
    expect(getDb).not.toHaveBeenCalled();
    expectNothingAsked();
  });

  it('[CL-TAX-09] rolls the choice back when the erasure refuses, and says it cannot be saved', async () => {
    const event = await markedEvent('to_requalify');
    eraseEventWithScope.mockResolvedValueOnce(err({ kind: 'unread_sent_message' }));

    await expect(send(event, choiceOf('non_conforming'))).resolves.toStrictEqual(
      refusedWith(UNAVAILABLE),
    );

    await expectUntouched(event);
  });

  it('[CL-TAX-09] rolls the choice back when the erasure throws, and lets the bug through', async () => {
    const event = await markedEvent('to_requalify');
    eraseEventWithScope.mockRejectedValueOnce(new Error('An eraser failed.'));

    await expect(send(event, choiceOf('non_conforming'))).rejects.toThrow('An eraser failed.');

    await expectUntouched(event);
  });

  it('says that the choice cannot be saved when the database is not configured', async () => {
    const event = await markedEvent('to_requalify');
    getDb.mockResolvedValueOnce({ ok: false, error: { kind: 'database-not-configured' } });

    await expect(send(event, choiceOf('conforms'))).resolves.toStrictEqual(
      refusedWith(UNAVAILABLE),
    );
    await expectUntouched(event);
  });

  it.each([
    ['log-in', '/log-in?next=%2Ftypes%2Fmedia-storm%2Freview-events'],
    ['choose-password', '/choose-password'],
  ] as const)(
    '[TRV-58] sends a device without an open session to %s before it reads the form, and changes nothing',
    async (kind, redirectTo) => {
      const event = await markedEvent('to_requalify');
      requireSession.mockResolvedValue({ ok: false, error: { kind, redirect: redirectTo } });
      const sentAway = { to: redirectTo };

      await expect(send(event, choiceOf('conforms'))).rejects.toMatchObject(sentAway);
      // A form with nothing to read, and a target that no list sent, answer the same.
      await expect(send(event, new FormData())).rejects.toMatchObject(sentAway);
      await expect(
        reviewEvent({ ...targetOf(event), typeId: '' }, IDLE, choiceOf('conforms')),
      ).rejects.toMatchObject(sentAway);
      await expectUntouched(event);
    },
  );

  it('[TRV-58] says that the choice cannot be saved on a server that cannot check sessions', async () => {
    const event = await markedEvent('to_requalify');
    requireSession.mockResolvedValue({ ok: false, error: { kind: 'database-not-configured' } });

    await expect(send(event, choiceOf('conforms'))).resolves.toStrictEqual(
      refusedWith(UNAVAILABLE),
    );
    await expectUntouched(event);
  });

  it.each([
    ['no type', { typeId: '' }],
    ['an event of no identifier', { eventId: 0 }],
    ['an event of a broken identifier', { eventId: 1.5 }],
    ['a broken version', { expectedVersion: 1.5 }],
  ] as const)(
    'checks the session against the list of types for a target that no list sent, with %s, and finds no event',
    async (_case, broken) => {
      const event = await markedEvent('to_requalify');

      await expect(
        reviewEvent({ ...targetOf(event), ...broken }, IDLE, choiceOf('conforms')),
      ).resolves.toStrictEqual(refusedWith(EVENT_GONE));

      expect(requireSession).toHaveBeenCalledWith('/types');
      await expectUntouched(event);
    },
  );
});
