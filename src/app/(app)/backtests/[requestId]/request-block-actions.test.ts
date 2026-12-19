import { asc, eq, inArray } from 'drizzle-orm';
import { refresh } from 'next/cache';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { requireSession } from '@/lib/auth';
import { get } from '@/lib/backtests';
import {
  backtestRequests,
  backtestRequestTypes,
  createTestDatabase,
  eventTypes,
  games,
  journalEntries,
  recalculationJobs,
  seasons,
  taskRuns,
} from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertEventType,
  insertPlayer,
  insertRequest,
  MEDIA_STORM,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { cancelRequest, reduceRequest, updateRequest } from './request-block-actions';
import { REASON_FIELD, removedTypeField, SEASON_FIELD } from './request-block-fields';

import type { RequestTarget } from './request-block-actions';
import type { Database, getDb } from '@/lib/db';
import type { RequestRow } from '@/lib/testing';

const harness = vi.hoisted(() => ({ getDb: vi.fn<typeof getDb>() }));

vi.mock(import('@/lib/auth'), () => ({ requireSession: vi.fn() }));
vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDb: harness.getDb,
}));
vi.mock(import('@/lib/backtests'), async (importOriginal) => {
  const original = await importOriginal();
  return { ...original, get: vi.fn(original.get) };
});
vi.mock(import('next/cache'), async (importOriginal) => ({
  ...(await importOriginal()),
  refresh: vi.fn(),
}));

// The request is created on 2 November 2026 and edited on 12 November, at 09:00 in Paris.
const CREATED_AT = toEpochMs(Date.UTC(2026, 10, 2, 10));
const EDITED_AT = toEpochMs(Date.UTC(2026, 10, 12, 8));
const FEUD = 'public-feud';
const SESSION = { id: 4, device: 'Phone', openedAt: CREATED_AT, passwordStatus: 'chosen' } as const;
const UPDATED = 'Request updated. Its prompt was produced again under the same reference.';
const REDUCED = 'Request reduced. Its prompt was produced again under the same reference.';
const GONE = 'This request no longer exists: open the to-do list to find the requests left.';
const NOT_SAVED = 'The request could not be saved right now: try again in a few minutes.';
const NOT_TO_DO =
  'This request was imported or canceled meanwhile, so it can no longer change: reload the screen to see it.';
const CHANGED_ELSEWHERE =
  'This changed on another device or in a scheduled task. Your input is kept below: compare it with the current version, then save again.';
// Two seasons with two games each: 2024-25 is over, since a later season has begun.
const SEASON_DAYS = [
  ['2024-25', '2024-10-22'],
  ['2024-25', '2025-06-22'],
  ['2025-26', '2025-10-21'],
  ['2025-26', '2026-06-19'],
] as const;

/** A form with `fields`, each a name and a text. */
function formOf(fields: Readonly<Record<string, string>> = {}): FormData {
  const formData = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    formData.set(name, value);
  }
  return formData;
}

/** Stores the games of two seasons, so that a reduction offers 2024-25 (CL-BKT-09). */
async function storeSeasons(db: Database): Promise<void> {
  const at = new Date(CREATED_AT);
  const statsSource = 'sportsdataverse_espn' as const;
  await db.insert(seasons).values([
    { season: '2024-25', statsSource },
    { season: '2025-26', statsSource },
  ]);
  await db.insert(games).values(
    SEASON_DAYS.map(([season, on]) => ({
      statsSource,
      sourceGameRef: `${season}:${on}`,
      season,
      phase: 'regular_season' as const,
      status: 'scheduled' as const,
      scheduledStartAt: at,
      gameDayOn: on,
      lastFetchedAt: at,
      scheduleChangedAt: at,
    })),
  );
}

/**
 * A database of the test's own, which `getDb()` gives the actions, with a request to do
 * over the media storm and the public feud, created on 2 November and edited on the 12th.
 */
async function servedRequest(): Promise<Readonly<{ db: Database; request: RequestRow }>> {
  const database = await createTestDatabase();
  onTestFinished(database.close);
  harness.getDb.mockResolvedValue({ ok: true, db: database.db });
  const { db } = database;
  onTestFinished(installFakeClock(fixedClock(CREATED_AT)));
  await insertEventType(db);
  await insertEventType(db, { id: FEUD, name: 'Public feud' });
  await storeSeasons(db);
  const player = await insertPlayer(db);
  const request = await insertRequest(db, {
    playerId: player.id,
    types: [
      { eventTypeId: MEDIA_STORM, startOn: '2023-10-24', endOn: '2026-11-02' },
      { eventTypeId: FEUD, startOn: '2023-10-24', endOn: '2026-11-02' },
    ],
  });
  onTestFinished(installFakeClock(fixedClock(EDITED_AT)));
  return { db, request };
}

/** The request `request` at the version the page showed. */
const targetOf = (request: RequestRow, expectedVersion = request.rowVersion): RequestTarget => ({
  requestId: request.id,
  expectedVersion,
});

/** The request's status, reference, version and cancellation as stored. */
async function stored(db: Database, request: RequestRow) {
  const [row] = await db
    .select({
      status: backtestRequests.status,
      reference: backtestRequests.reference,
      rowVersion: backtestRequests.rowVersion,
      reason: backtestRequests.cancellationReasonText,
    })
    .from(backtestRequests)
    .where(eq(backtestRequests.id, request.id));
  return row;
}

/** The planned types of the request, by identifier: requested or not, and their periods. */
async function typesOf(db: Database, request: RequestRow) {
  return db
    .select({
      id: backtestRequestTypes.eventTypeId,
      isRequested: backtestRequestTypes.isRequested,
      startOn: backtestRequestTypes.periodStartOn,
      endOn: backtestRequestTypes.periodEndOn,
    })
    .from(backtestRequestTypes)
    .where(eq(backtestRequestTypes.backtestRequestId, request.id))
    .orderBy(asc(backtestRequestTypes.eventTypeId));
}

/** The keys of the journal entries, in their order (TRV-41). */
async function journaled(db: Database): Promise<readonly string[]> {
  const rows = await db
    .select({ key: journalEntries.messageKey })
    .from(journalEntries)
    .orderBy(asc(journalEntries.id));
  return rows.map((row) => row.key);
}

/** Whether any recalculation job or task run was written (C-38). */
async function recordedWork(db: Database): Promise<number> {
  const jobs = await db.select().from(recalculationJobs);
  const runs = await db.select().from(taskRuns);
  return jobs.length + runs.length;
}

/** What an edit left beside the request: its journal, the work recorded and the renders asked. */
async function sideEffects(db: Database) {
  return {
    journal: await journaled(db),
    work: await recordedWork(db),
    refreshes: vi.mocked(refresh).mock.calls.length,
  };
}

/** A refusal on the whole form. */
const failed = (message: string) => ({ status: 'failed', message, fieldErrors: {} });

describe('the actions of the request block', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(requireSession).mockResolvedValue({ ok: true, value: SESSION });
  });

  it('[IHM-27] [BKT-15] updates the request under the same reference, ends its periods on the update day, and shows the page again', async () => {
    const { db, request } = await servedRequest();

    await expect(updateRequest(targetOf(request))).resolves.toStrictEqual({
      status: 'succeeded',
      message: UPDATED,
    });

    expect(requireSession).toHaveBeenCalledExactlyOnceWith(`/backtests/${String(request.id)}`);
    await expect(stored(db, request)).resolves.toStrictEqual({
      status: 'to_do',
      reference: request.reference,
      rowVersion: request.rowVersion + 1,
      reason: null,
    });
    await expect(typesOf(db, request)).resolves.toStrictEqual([
      { id: MEDIA_STORM, isRequested: true, startOn: '2023-10-24', endOn: '2026-11-12' },
      { id: FEUD, isRequested: true, startOn: '2023-10-24', endOn: '2026-11-12' },
    ]);
    await expect(sideEffects(db)).resolves.toStrictEqual({
      journal: ['backtest_request_updated'],
      work: 0,
      refreshes: 1,
    });
  });

  it('[IHM-27] [BKT-15] takes the checked types out of the prompt, keeps them planned, and records nothing else', async () => {
    const { db, request } = await servedRequest();

    const form = formOf({ [removedTypeField(FEUD)]: 'on' });

    await expect(reduceRequest(targetOf(request), form)).resolves.toStrictEqual({
      status: 'succeeded',
      message: REDUCED,
    });

    await expect(typesOf(db, request)).resolves.toStrictEqual([
      { id: MEDIA_STORM, isRequested: true, startOn: '2023-10-24', endOn: '2026-11-02' },
      { id: FEUD, isRequested: false, startOn: '2023-10-24', endOn: '2026-11-02' },
    ]);
    await expect(stored(db, request)).resolves.toMatchObject({
      reference: request.reference,
      rowVersion: request.rowVersion + 1,
    });
    await expect(sideEffects(db)).resolves.toStrictEqual({
      journal: ['backtest_request_reduced'],
      work: 0,
      refreshes: 1,
    });
  });

  it('[IHM-27] [CL-BKT-09] ends every period with the season chosen, an empty choice keeping the ends', async () => {
    const { db, request } = await servedRequest();

    await reduceRequest(targetOf(request), formOf({ [SEASON_FIELD]: '2024-25' }));

    await expect(typesOf(db, request)).resolves.toStrictEqual([
      { id: MEDIA_STORM, isRequested: true, startOn: '2023-10-24', endOn: '2025-06-22' },
      { id: FEUD, isRequested: true, startOn: '2023-10-24', endOn: '2025-06-22' },
    ]);

    await reduceRequest(targetOf(request, request.rowVersion + 1), formOf({ [SEASON_FIELD]: '' }));

    await expect(typesOf(db, request)).resolves.toStrictEqual([
      { id: MEDIA_STORM, isRequested: true, startOn: '2023-10-24', endOn: '2025-06-22' },
      { id: FEUD, isRequested: true, startOn: '2023-10-24', endOn: '2025-06-22' },
    ]);
  });

  it('[CL-BKT-09] refuses on its field a season that the request does not offer, and changes nothing', async () => {
    const { db, request } = await servedRequest();
    const message =
      'This season is no longer offered for this request: choose another one or keep the current ends.';

    await expect(
      reduceRequest(targetOf(request), formOf({ [SEASON_FIELD]: '2025-26' })),
    ).resolves.toStrictEqual({
      status: 'failed',
      message,
      fieldErrors: { [SEASON_FIELD]: [message] },
    });

    await expect(stored(db, request)).resolves.toMatchObject({ rowVersion: request.rowVersion });
    expect(refresh).not.toHaveBeenCalled();
  });

  it('[IHM-27] [CL-BKT-09] refuses a reduction that leaves no type, with its own sentence', async () => {
    const { db, request } = await servedRequest();

    const form = formOf({ [removedTypeField(MEDIA_STORM)]: 'on', [removedTypeField(FEUD)]: 'on' });

    await expect(reduceRequest(targetOf(request), form)).resolves.toStrictEqual(
      failed(
        'This reduction would leave no type to research. Choose a later season or keep at least one type.',
      ),
    );

    await expect(typesOf(db, request)).resolves.toMatchObject([
      { isRequested: true },
      { isRequested: true },
    ]);
  });

  it('[CL-BKT-08] refuses an update that leaves no type, with its own sentence', async () => {
    const { db, request } = await servedRequest();
    await db
      .update(eventTypes)
      .set({ status: 'withdrawn', withdrawalReasonKind: 'entered', withdrawalReason: 'Too rare.' })
      .where(inArray(eventTypes.id, [MEDIA_STORM, FEUD]));

    await expect(updateRequest(targetOf(request))).resolves.toStrictEqual(
      failed(
        'This update would leave no type to research. Validate a research type or cancel the request.',
      ),
    );
  });

  it('[IHM-27] [BKT-14] cancels the request with the reason entered, trimmed', async () => {
    const { db, request } = await servedRequest();

    await expect(
      cancelRequest(targetOf(request), formOf({ [REASON_FIELD]: '  Research done by hand. ' })),
    ).resolves.toStrictEqual({ status: 'succeeded', message: 'Request canceled.' });

    await expect(stored(db, request)).resolves.toStrictEqual({
      status: 'canceled',
      reference: request.reference,
      rowVersion: request.rowVersion + 1,
      reason: 'Research done by hand.',
    });
    await expect(journaled(db)).resolves.toStrictEqual(['backtest_request_canceled']);
    await expect(recordedWork(db)).resolves.toBe(0);
    expect(refresh).toHaveBeenCalledOnce();
  });

  it('[BKT-14] cancels without a reason when none is entered', async () => {
    const { db, request } = await servedRequest();

    await cancelRequest(targetOf(request), formOf());

    await expect(stored(db, request)).resolves.toMatchObject({ status: 'canceled', reason: null });
  });

  it.each([
    [
      'holds a quotation mark',
      'He said "enough".',
      'The reason contains a quotation mark ("): remove it.',
    ],
    [
      'is too long',
      'x'.repeat(201),
      'The reason has 201 characters, more than the maximum of 200: shorten it.',
    ],
  ])(
    '[BKT-14] [DSN-21] refuses on its field a reason that %s, and cancels nothing',
    async (_name, reason, message) => {
      const { db, request } = await servedRequest();

      await expect(
        cancelRequest(targetOf(request), formOf({ [REASON_FIELD]: reason })),
      ).resolves.toStrictEqual({
        status: 'failed',
        message,
        fieldErrors: { [REASON_FIELD]: [message] },
      });

      await expect(stored(db, request)).resolves.toMatchObject({ status: 'to_do' });
    },
  );

  it('[CL-IHM-18] shows the request as it now stands, after an edit made elsewhere, and the next attempt saves it', async () => {
    const { request } = await servedRequest();
    await reduceRequest(targetOf(request), formOf({ [removedTypeField(FEUD)]: 'on' }));
    vi.mocked(refresh).mockClear();

    const refused = await updateRequest(targetOf(request));

    expect(refused).toStrictEqual({
      status: 'changed_elsewhere',
      message: CHANGED_ELSEWHERE,
      current: {
        version: request.rowVersion + 1,
        facts: [
          ['Status', 'To do'],
          ['Media storm', 'From Tue 24 Oct 2023 to Mon 2 Nov 2026'],
        ],
      },
    });
    expect(refresh).not.toHaveBeenCalled();
    await expect(updateRequest(targetOf(request, request.rowVersion + 1))).resolves.toMatchObject({
      status: 'succeeded',
    });
  });

  it.each([
    ['reduction', reduceRequest, { [removedTypeField(FEUD)]: 'on' }],
    ['cancellation', cancelRequest, { [REASON_FIELD]: 'Done by hand.' }],
  ] as const)(
    '[CL-IHM-18] refuses a %s of a version that changed elsewhere, and changes nothing',
    async (_edit, edit, fields) => {
      const { db, request } = await servedRequest();
      await updateRequest(targetOf(request));
      vi.mocked(refresh).mockClear();

      await expect(edit(targetOf(request), formOf(fields))).resolves.toMatchObject({
        status: 'changed_elsewhere',
        current: { version: request.rowVersion + 1 },
      });

      await expect(stored(db, request)).resolves.toMatchObject({
        status: 'to_do',
        rowVersion: request.rowVersion + 1,
        reason: null,
      });
      await expect(typesOf(db, request)).resolves.toMatchObject([
        { id: MEDIA_STORM, isRequested: true },
        { id: FEUD, isRequested: true },
      ]);
      expect(refresh).not.toHaveBeenCalled();
    },
  );

  it('[CL-IHM-19] says that the request no longer exists when it went after the edit was refused', async () => {
    const { request } = await servedRequest();
    vi.mocked(get).mockResolvedValueOnce(null);

    await expect(
      cancelRequest(targetOf(request, request.rowVersion + 1), formOf()),
    ).resolves.toStrictEqual(failed(GONE));
  });

  it('[BKT-13] refuses an edit of a request no longer to do before its version, which it does not judge', async () => {
    const { db, request } = await servedRequest();
    await cancelRequest(targetOf(request), formOf());

    for (const edit of [updateRequest, reduceRequest, cancelRequest]) {
      await expect(edit(targetOf(request), formOf())).resolves.toStrictEqual(failed(NOT_TO_DO));
    }
    await expect(stored(db, request)).resolves.toMatchObject({ status: 'canceled' });
  });

  it('[CL-IHM-19] says that a request that no longer exists was not edited', async () => {
    const { request } = await servedRequest();

    await expect(
      updateRequest(targetOf({ ...request, id: request.id + 1 })),
    ).resolves.toStrictEqual(failed(GONE));
  });

  it.each([
    ['an identifier of zero', { requestId: 0, expectedVersion: 1 }],
    ['a fractional identifier', { requestId: 1.5, expectedVersion: 1 }],
    ['an identifier beyond the column', { requestId: 2_147_483_648, expectedVersion: 1 }],
    ['a negative version', { requestId: 1, expectedVersion: -1 }],
  ])('[CL-IHM-19] refuses %s before any session check', async (_name, target) => {
    await expect(updateRequest(target)).resolves.toStrictEqual(failed(GONE));

    expect(requireSession).not.toHaveBeenCalled();
  });

  it('[IHM-10] sends a device without an open session to the login page, and edits nothing', async () => {
    const { db, request } = await servedRequest();
    const logIn = '/log-in?next=%2Fbacktests%2F7';
    const redirected: unknown = expect.stringContaining(`;${logIn};`);
    vi.mocked(requireSession).mockResolvedValue({
      ok: false,
      error: { kind: 'log-in', redirect: logIn, ended: null },
    });

    await expect(cancelRequest(targetOf(request), formOf())).rejects.toMatchObject({
      digest: redirected,
    });

    await expect(stored(db, request)).resolves.toMatchObject({ status: 'to_do' });
  });

  it('says the request was not saved when the session cannot be checked or the database fails', async () => {
    const { db, request } = await servedRequest();
    vi.mocked(requireSession).mockResolvedValueOnce({
      ok: false,
      error: { kind: 'database-not-configured' },
    });

    await expect(updateRequest(targetOf(request))).resolves.toStrictEqual(failed(NOT_SAVED));

    harness.getDb.mockResolvedValue({ ok: false, error: { kind: 'database-not-configured' } });

    await expect(updateRequest(targetOf(request))).resolves.toStrictEqual(failed(NOT_SAVED));
    await expect(stored(db, request)).resolves.toMatchObject({ rowVersion: request.rowVersion });
  });
});
