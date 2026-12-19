import { asc, eq } from 'drizzle-orm';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { requireSession } from '@/lib/auth';
import { get, proposedSupplements } from '@/lib/backtests';
import {
  backtestRequests,
  backtestRequestTypes,
  createTestDatabase,
  eventTypes,
  eventTypeStatusChanges,
  playerIndicators,
} from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertCalendarType,
  insertEventType,
  insertImport,
  insertLeagueSeason,
  insertPlayer,
  insertRequest,
  insertUnmappedPlayer,
  MEDIA_STORM,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { acceptProposal, requestBacktest, updateRequest } from './backtest-block-actions';
import { KIND_FIELD } from './backtest-block-fields';

import type { BlockActionState } from './backtest-block-actions';
import type { Database, getDb } from '@/lib/db';

// The database that `getDb()` gives the actions, and what `redirect()` throws in these
// tests: the address it sends the device to.
const harness = vi.hoisted(() => ({
  getDb: vi.fn<typeof getDb>(),
  Redirected: class Redirected extends Error {
    readonly to: string;

    constructor(to: string) {
      super(`Redirected to ${to}`);
      this.to = to;
    }
  },
}));

vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDb: harness.getDb,
}));
vi.mock(import('next/navigation'), async (importOriginal) => ({
  ...(await importOriginal()),
  redirect: (to: string) => {
    throw new harness.Redirected(to);
  },
}));
vi.mock(import('@/lib/auth'), () => ({ requireSession: vi.fn() }));

// Friday 20 November 2026, 09:00 in Paris: the owner's day of every action is the 20th.
const AT = toEpochMs(Date.UTC(2026, 10, 20, 8));
// The creation of a profiled player's first request, and of a later request to do.
const NOV_2 = new Date(Date.UTC(2026, 10, 2, 9));
const NOV_5 = new Date(Date.UTC(2026, 10, 5, 9));
// The validation of the public feud, after the request to do.
const NOV_10 = new Date(Date.UTC(2026, 10, 10, 9));
const FEUD = 'public-feud';
const INJURY = 'injury-return';
const IDLE: BlockActionState = { status: 'idle' };
const OPEN_SESSION = {
  ok: true,
  value: { id: 4, device: 'Phone', openedAt: AT, passwordStatus: 'chosen' },
} as const;
const UNKNOWN_PLAYER = '0b7a6f2e-3c4d-4e5f-8a9b-0c1d2e3f4a5b';

// What each refusal says.
const NO_REQUEST_POSSIBLE =
  'To request a backtest, first validate an event type that research can look for. Types derived from the calendar need no backtest.';
const COVERAGE_COMPLETE = 'Coverage is complete up to today. Redo the backtest instead?';
const CAREER_NOT_STARTED =
  "The player's first NBA game comes after today, so there is nothing to research yet.";
const PLAYER_NOT_FOUND =
  'This player is no longer followed. Open the players list to choose another.';
const PLAYER_WITHDRAWN =
  'This player is withdrawn, so nothing can be requested for him. Reactivate him first.';
const NOT_PROPOSED =
  'This supplement is no longer proposed. Reload the page to see what is proposed now.';
const NOT_TO_DO =
  'This request is no longer to do: it was imported or canceled meanwhile. Reload the page to see it as it now stands.';
const GONE = 'This item no longer exists';
const NO_TYPE_LEFT =
  'This update would leave no type to research. Validate a research type or cancel the request.';
const UNAVAILABLE = 'The app could not do this now. Try again, and if it fails again, try later.';

const refused = (message: string): BlockActionState => ({ status: 'refused', message });
const redirectedTo = (requestId: number) =>
  new harness.Redirected(`/backtests/${String(requestId)}`);

/** A database of the test's own, which the actions reach through `getDb()`, and an open session. */
async function servedDatabase(): Promise<Database> {
  onTestFinished(installFakeClock(fixedClock(AT)));
  const database = await createTestDatabase();
  onTestFinished(database.close);
  harness.getDb.mockResolvedValue({ ok: true, db: database.db });
  vi.mocked(requireSession).mockReset();
  vi.mocked(requireSession).mockResolvedValue(OPEN_SESSION);
  return database.db;
}

/** The form of "Request a backtest", with the choice `kind` when one is made. */
function form(kind?: string): FormData {
  const data = new FormData();
  if (kind !== undefined) {
    data.set(KIND_FIELD, kind);
  }
  return data;
}

/** The player's requests in the order of their creation. */
async function requestsOf(db: Database, playerId: string) {
  return db
    .select({
      id: backtestRequests.id,
      kind: backtestRequests.kind,
      trigger: backtestRequests.trigger,
      status: backtestRequests.status,
    })
    .from(backtestRequests)
    .where(eq(backtestRequests.playerId, playerId))
    .orderBy(asc(backtestRequests.id));
}

/** The types that a request plans. */
async function typesOf(db: Database, requestId: number) {
  const rows = await db
    .select({ id: backtestRequestTypes.eventTypeId })
    .from(backtestRequestTypes)
    .where(eq(backtestRequestTypes.backtestRequestId, requestId))
    .orderBy(asc(backtestRequestTypes.eventTypeId));
  return rows.map(({ id }) => id);
}

/**
 * A paused player whose first request, of 2 November, planned the media storm from
 * 24 October 2023 to that day, and whose import covered it to `coveredEnd`: the whole of
 * his career up to today by default, so that "Fill gaps" finds nothing to add.
 */
async function profiledPlayer(db: Database, coveredEnd = '2026-11-20') {
  await insertEventType(db);
  const player = await insertUnmappedPlayer(db, {
    displayName: 'Tobin Ashgrove',
    status: 'paused',
  });
  const request = await insertRequest(db, {
    playerId: player.id,
    types: [{ eventTypeId: MEDIA_STORM, startOn: '2023-10-24', endOn: '2026-11-02' }],
    overrides: { createdOn: '2026-11-02', createdAt: NOV_2 },
  });
  await insertImport(db, {
    request,
    covered: [{ eventTypeId: MEDIA_STORM, startOn: '2023-10-24', endOn: coveredEnd }],
    importedAt: new Date(AT),
  });
  return player;
}

/** A request to do of the player, created on 5 November, planning the media storm. */
async function requestToDo(db: Database, playerId: string) {
  return insertRequest(db, {
    playerId,
    types: [{ eventTypeId: MEDIA_STORM, startOn: '2026-11-03', endOn: '2026-11-05' }],
    overrides: { kind: 'supplement', createdOn: '2026-11-05', createdAt: NOV_5 },
  });
}

/** Validates the public feud on 10 November, after the request to do (TAX-20). */
async function validateFeudLater(db: Database) {
  await insertEventType(db, { id: FEUD, name: 'Public feud' });
  await db.insert(eventTypeStatusChanges).values({
    eventTypeId: FEUD,
    changedAt: NOV_10,
    fromStatus: 'proposed',
    toStatus: 'validated',
  });
}

/** Where `answer` sent the device: the address of its redirect, or '' when it answered. */
async function redirectOf(answer: Promise<unknown>): Promise<string> {
  try {
    await answer;
  } catch (error_) {
    if (error_ instanceof harness.Redirected) {
      return error_.to;
    }
    throw error_;
  }
  return '';
}

/** Accepts the supplement of the media storm alone for the player `playerId`. */
async function acceptStorm(playerId: string) {
  return acceptProposal({ proposal: 'type', eventTypeId: MEDIA_STORM, playerId });
}

/** A profiled player with a request to do, the public feud validated after it, and its version. */
async function updatable(db: Database) {
  const player = await profiledPlayer(db);
  const open = await requestToDo(db, player.id);
  await validateFeudLater(db);
  const detail = await get(db, open.id, AT);
  return { player, open, version: detail?.rowVersion ?? 0 };
}

describe('requestBacktest', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[CA-BKT-02] [BKT-02] [CL-BKT-03] creates nothing and explains that a type must be validated first, a calendar-derived one not counting', async () => {
    const db = await servedDatabase();
    await insertCalendarType(db);
    const player = await insertUnmappedPlayer(db, { displayName: 'Lasse Moorcroft' });

    await expect(requestBacktest(player.id, IDLE, form())).resolves.toStrictEqual(
      refused(NO_REQUEST_POSSIBLE),
    );
    await expect(requestsOf(db, player.id)).resolves.toStrictEqual([]);
  });

  it('[BKT-01] [BKT-08] creates an initial request asked by hand for a player without a backtest, and leads to it', async () => {
    const db = await servedDatabase();
    await insertEventType(db);
    const player = await insertUnmappedPlayer(db, { displayName: 'Lasse Moorcroft' });

    const to = await redirectOf(requestBacktest(player.id, IDLE, form()));

    const [created] = await requestsOf(db, player.id);
    expect(created).toMatchObject({ kind: 'initial', trigger: 'manual_action', status: 'to_do' });
    expect(to).toBe(`/backtests/${String(created?.id)}`);
    expect(requireSession).toHaveBeenCalledExactlyOnceWith(`/players/${player.id}`);
  });

  it('[CA-BKT-03] [BKT-07] creates nothing for a player with a request to do and opens that request', async () => {
    const db = await servedDatabase();
    await insertEventType(db);
    const player = await insertUnmappedPlayer(db, { displayName: 'Lasse Moorcroft' });
    const open = await insertRequest(db, { playerId: player.id });

    await expect(requestBacktest(player.id, IDLE, form('full_redo'))).rejects.toStrictEqual(
      redirectedTo(open.id),
    );
    await expect(requestsOf(db, player.id)).resolves.toStrictEqual([
      { id: open.id, kind: 'initial', trigger: 'manual_action', status: 'to_do' },
    ]);
  });

  it('[BKT-01] [CL-BKT-05] reads "Fill gaps" by default, which a complete coverage refuses with the offer to redo', async () => {
    const db = await servedDatabase();
    const player = await profiledPlayer(db);

    await expect(requestBacktest(player.id, IDLE, form())).resolves.toStrictEqual(
      refused(COVERAGE_COMPLETE),
    );
    await expect(requestBacktest(player.id, IDLE, form('supplement'))).resolves.toStrictEqual(
      refused(COVERAGE_COMPLETE),
    );
    await expect(requestBacktest(player.id, IDLE, form('everything'))).resolves.toStrictEqual(
      refused(COVERAGE_COMPLETE),
    );
    await expect(requestsOf(db, player.id)).resolves.toHaveLength(1);
  });

  it('[BKT-01] creates a full redo on "Redo" when the coverage is complete', async () => {
    const db = await servedDatabase();
    const player = await profiledPlayer(db);

    await expect(requestBacktest(player.id, IDLE, form('full_redo'))).rejects.toBeInstanceOf(
      harness.Redirected,
    );
    await expect(requestsOf(db, player.id)).resolves.toMatchObject([
      { status: 'imported' },
      { kind: 'full_redo', trigger: 'manual_action', status: 'to_do' },
    ]);
  });

  it('[BKT-01] [BKT-09] creates a supplement on "Fill gaps" when the coverage lacks days', async () => {
    const db = await servedDatabase();
    const player = await profiledPlayer(db, '2025-06-30');

    await expect(requestBacktest(player.id, IDLE, form('supplement'))).rejects.toBeInstanceOf(
      harness.Redirected,
    );
    await expect(requestsOf(db, player.id)).resolves.toMatchObject([
      { status: 'imported' },
      { kind: 'supplement', trigger: 'manual_action', status: 'to_do' },
    ]);
  });

  it('[BKT-01] refuses a withdrawn player and a player that no longer exists, without asking for a malformed identifier', async () => {
    const db = await servedDatabase();
    await insertEventType(db);
    const withdrawn = await insertPlayer(db, { source: 'p03', overrides: { status: 'withdrawn' } });

    await expect(requestBacktest(withdrawn.id, IDLE, form())).resolves.toStrictEqual(
      refused(PLAYER_WITHDRAWN),
    );
    await expect(requestBacktest(UNKNOWN_PLAYER, IDLE, form())).resolves.toStrictEqual(
      refused(PLAYER_NOT_FOUND),
    );
    vi.mocked(requireSession).mockClear();
    await expect(requestBacktest('not-a-player', IDLE, form())).resolves.toStrictEqual(
      refused(PLAYER_NOT_FOUND),
    );
    expect(requireSession).not.toHaveBeenCalled();
    await expect(requestsOf(db, withdrawn.id)).resolves.toStrictEqual([]);
  });

  it('[BKT-08] [CL-BKT-10] explains that nothing can be researched while his first NBA game comes after today', async () => {
    const db = await servedDatabase();
    await insertEventType(db);
    const player = await insertPlayer(db);
    const games = await insertLeagueSeason(db, '2024-25');
    const [gameId = 0] = games.values();
    await db.insert(playerIndicators).values({
      playerId: player.id,
      indicatorSeason: '2024-25',
      gamesPlayedThisSeason: 0,
      firstNbaGameId: gameId,
      firstNbaGameOn: '2026-11-21',
      computedAt: new Date(AT),
    });

    await expect(requestBacktest(player.id, IDLE, form())).resolves.toStrictEqual(
      refused(CAREER_NOT_STARTED),
    );
  });

  it('[TRV-58] sends a device without a session to the login page and creates nothing', async () => {
    const db = await servedDatabase();
    await insertEventType(db);
    const player = await insertUnmappedPlayer(db, { displayName: 'Lasse Moorcroft' });
    const login = `/log-in?next=%2Fplayers%2F${player.id}`;
    vi.mocked(requireSession).mockResolvedValue({
      ok: false,
      error: { kind: 'log-in', redirect: login, ended: null },
    });

    await expect(requestBacktest(player.id, IDLE, form())).rejects.toStrictEqual(
      new harness.Redirected(login),
    );
    await expect(requestsOf(db, player.id)).resolves.toStrictEqual([]);
  });

  it('says that the app could not do it when the session or the database cannot be read', async () => {
    const db = await servedDatabase();
    await insertEventType(db);
    const player = await insertUnmappedPlayer(db, { displayName: 'Lasse Moorcroft' });
    vi.mocked(requireSession).mockResolvedValueOnce({
      ok: false,
      error: { kind: 'database-not-configured' },
    });

    await expect(requestBacktest(player.id, IDLE, form())).resolves.toStrictEqual(
      refused(UNAVAILABLE),
    );

    harness.getDb.mockResolvedValueOnce({ ok: false, error: { kind: 'database-not-configured' } });

    await expect(requestBacktest(player.id, IDLE, form())).resolves.toStrictEqual(
      refused(UNAVAILABLE),
    );
    await expect(requestsOf(db, player.id)).resolves.toStrictEqual([]);
  });
});

describe('acceptProposal', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[BKT-06] [CL-BKT-07] accepts the supplement after an incomplete import and leads to it', async () => {
    const db = await servedDatabase();
    const player = await profiledPlayer(db, '2025-06-30');

    const to = await redirectOf(
      acceptProposal({ proposal: 'incomplete_import', playerId: player.id }),
    );

    const [, created] = await requestsOf(db, player.id);
    expect(created).toMatchObject({
      kind: 'supplement',
      trigger: 'incomplete_import',
      status: 'to_do',
    });
    expect(to).toBe(`/backtests/${String(created?.id)}`);
    expect(requireSession).toHaveBeenCalledExactlyOnceWith(`/players/${player.id}`);
  });

  it('[BKT-05] [CL-BKT-26] accepts the supplement of a type that his coverage lacks, limited to that type', async () => {
    const db = await servedDatabase();
    const player = await profiledPlayer(db);
    await insertEventType(db, { id: FEUD, name: 'Public feud' });

    await expect(
      acceptProposal({ proposal: 'type', eventTypeId: FEUD, playerId: player.id }),
    ).rejects.toBeInstanceOf(harness.Redirected);

    const [, created] = await requestsOf(db, player.id);
    expect(created).toMatchObject({ kind: 'supplement', status: 'to_do' });
    await expect(typesOf(db, created?.id ?? 0)).resolves.toStrictEqual([FEUD]);
  });

  it('[BKT-07] [CL-BKT-26] creates nothing for a player with a request to do, and leads to that request', async () => {
    const db = await servedDatabase();
    const player = await profiledPlayer(db, '2025-06-30');
    const open = await requestToDo(db, player.id);

    await expect(
      acceptProposal({ proposal: 'incomplete_import', playerId: player.id }),
    ).rejects.toStrictEqual(redirectedTo(open.id));
    await expect(requestsOf(db, player.id)).resolves.toHaveLength(2);
  });

  it('[BKT-05] refuses a supplement that is no longer proposed, and a malformed acceptance without asking for it', async () => {
    const db = await servedDatabase();
    const player = await profiledPlayer(db);

    await expect(acceptStorm(player.id)).resolves.toStrictEqual(refused(NOT_PROPOSED));
    vi.mocked(requireSession).mockClear();
    await expect(acceptStorm('not-a-player')).resolves.toStrictEqual(refused(NOT_PROPOSED));
    expect(requireSession).not.toHaveBeenCalled();
    await expect(requestsOf(db, player.id)).resolves.toHaveLength(1);
  });

  it('[BKT-05] refuses a withdrawn player and a player that no longer exists', async () => {
    const db = await servedDatabase();
    await insertEventType(db);
    const withdrawn = await insertPlayer(db, { source: 'p03', overrides: { status: 'withdrawn' } });

    await expect(acceptStorm(withdrawn.id)).resolves.toStrictEqual(refused(PLAYER_WITHDRAWN));
    await expect(acceptStorm(UNKNOWN_PLAYER)).resolves.toStrictEqual(refused(PLAYER_NOT_FOUND));
    await expect(requestsOf(db, withdrawn.id)).resolves.toStrictEqual([]);
  });

  it('says that the app could not do it when the database cannot be read', async () => {
    const db = await servedDatabase();
    const player = await profiledPlayer(db, '2025-06-30');
    harness.getDb.mockResolvedValueOnce({ ok: false, error: { kind: 'database-not-configured' } });

    await expect(
      acceptProposal({ proposal: 'incomplete_import', playerId: player.id }),
    ).resolves.toStrictEqual(refused(UNAVAILABLE));
    await expect(requestsOf(db, player.id)).resolves.toHaveLength(1);
  });
});

describe('updateRequest', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[BKT-05] [BKT-15] [CL-BKT-26] offers, then makes, the update of the request to do that takes the type validated after it, and leads to it', async () => {
    const db = await servedDatabase();
    const { player, open, version } = await updatable(db);
    await expect(proposedSupplements(db, { playerId: player.id })).resolves.toMatchObject([
      { proposal: 'type', eventType: { id: FEUD }, offer: { action: 'update' } },
    ]);

    await expect(
      updateRequest({ playerId: player.id, requestId: open.id, expectedVersion: version }),
    ).rejects.toStrictEqual(redirectedTo(open.id));

    await expect(typesOf(db, open.id)).resolves.toStrictEqual([MEDIA_STORM, FEUD]);
    expect(requireSession).toHaveBeenCalledExactlyOnceWith(`/players/${player.id}`);
  });

  it('[CL-IHM-18] shows a request changed meanwhile as it now stands, with its version and its requested types only', async () => {
    const db = await servedDatabase();
    const { player, open, version } = await updatable(db);
    // A type that a reduction took out of the prompt stays planned, not requested (CL-BKT-07).
    await insertEventType(db, { id: INJURY, name: 'Return from injury' });
    await db.insert(backtestRequestTypes).values({
      backtestRequestId: open.id,
      eventTypeId: INJURY,
      sheetVersionNumber: 1,
      periodStartOn: '2026-11-03',
      periodEndOn: '2026-11-05',
      isRequested: false,
    });

    await expect(
      updateRequest({ playerId: player.id, requestId: open.id, expectedVersion: version + 1 }),
    ).resolves.toStrictEqual({
      status: 'changed_elsewhere',
      message:
        'This changed on another device or in a scheduled task. Your input is kept below: compare it with the current version, then save again.',
      current: {
        version,
        facts: [
          ['Reference', open.reference],
          ['Status', 'To do'],
          ['Requested types', 'Media storm'],
        ],
      },
    });
    await expect(typesOf(db, open.id)).resolves.toStrictEqual([INJURY, MEDIA_STORM]);
  });

  it('[BKT-13] [BKT-15] says that a request canceled meanwhile is no longer to do, even at a stale version', async () => {
    const db = await servedDatabase();
    const { player, open, version } = await updatable(db);
    await db
      .update(backtestRequests)
      .set({ status: 'canceled', canceledAt: new Date(AT), rowVersion: version + 1 })
      .where(eq(backtestRequests.id, open.id));

    await expect(
      updateRequest({ playerId: player.id, requestId: open.id, expectedVersion: version }),
    ).resolves.toStrictEqual(refused(NOT_TO_DO));
  });

  it('[CL-BKT-08] [CL-IHM-19] refuses an update that would leave no type, and a request that no longer exists', async () => {
    const db = await servedDatabase();
    const player = await profiledPlayer(db);
    const open = await requestToDo(db, player.id);
    const detail = await get(db, open.id, AT);
    const version = detail?.rowVersion ?? 0;
    await db
      .update(eventTypes)
      .set({
        status: 'withdrawn',
        withdrawalReasonKind: 'entered',
        withdrawalReason: 'Too rare to research.',
      })
      .where(eq(eventTypes.id, MEDIA_STORM));

    await expect(
      updateRequest({ playerId: player.id, requestId: open.id, expectedVersion: version }),
    ).resolves.toStrictEqual(refused(NO_TYPE_LEFT));
    await expect(
      updateRequest({ playerId: player.id, requestId: open.id + 1, expectedVersion: version }),
    ).resolves.toStrictEqual(refused(GONE));
    vi.mocked(requireSession).mockClear();
    await expect(
      updateRequest({ playerId: player.id, requestId: -1, expectedVersion: version }),
    ).resolves.toStrictEqual(refused(GONE));
    expect(requireSession).not.toHaveBeenCalled();
  });

  it('says that the app could not do it when the database cannot be read', async () => {
    const db = await servedDatabase();
    const { player, open, version } = await updatable(db);
    harness.getDb.mockResolvedValueOnce({ ok: false, error: { kind: 'database-not-configured' } });

    await expect(
      updateRequest({ playerId: player.id, requestId: open.id, expectedVersion: version }),
    ).resolves.toStrictEqual(refused(UNAVAILABLE));
    await expect(typesOf(db, open.id)).resolves.toStrictEqual([MEDIA_STORM]);
  });
});
