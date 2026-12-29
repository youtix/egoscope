import { eq, isNotNull } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  backtestRequests,
  createTestDatabase,
  eventTypeStatusChanges,
  followedPlayers,
  journalEntries,
  playerIndicators,
  serveTestDatabase,
} from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertEventType,
  insertImport,
  insertLeagueSeason,
  insertRequest,
  insertUnmappedPlayer,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { acceptSheetSupplement } from './supplement-actions';

import type * as Backtests from '@/lib/backtests';
import type { Database } from '@/lib/db';

const harness = vi.hoisted(() => ({
  requireSession: vi.fn(),
  refresh: vi.fn(),
  acceptSupplement: vi.fn<typeof Backtests.acceptSupplement>(),
}));
vi.mock(import('@/lib/auth'), async (importOriginal) => ({
  ...(await importOriginal()),
  requireSession: harness.requireSession,
}));
vi.mock(import('next/cache'), async (importOriginal) => ({
  ...(await importOriginal()),
  refresh: harness.refresh,
}));
// The real acceptance, watched, so that a test can make a step after it fail.
vi.mock(import('@/lib/backtests'), async (importOriginal) => {
  const original = await importOriginal();
  harness.acceptSupplement.mockImplementation(original.acceptSupplement);
  return { ...original, acceptSupplement: harness.acceptSupplement };
});

/** What `redirect()` throws, so that a test reads where the action sends the device. */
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
const ONE_HOUR_MS = 3_600_000;
const TYPE_ID = 'practice-walkout';
const GONE_PLAYER = '6f1c2a4e-9b7d-4c3a-8e5f-1a2b3c4d5e6f';
const SUCCEEDED = { status: 'succeeded' };
const NOT_PROPOSED =
  'This supplement is no longer proposed. Reload the page to see what is proposed now.';
const UNAVAILABLE = 'The app could not do this now. Try again, and if it fails again, try later.';

const failed = (message: string) => ({ status: 'failed', message });

/** A served database that holds the media storm and a validated research type. */
async function validatedType(): Promise<Database> {
  onTestFinished(installFakeClock(fixedClock(AT)));
  const database = await createTestDatabase();
  onTestFinished(database.close);
  onTestFinished(serveTestDatabase(database));
  await insertEventType(database.db);
  await insertEventType(database.db, { id: TYPE_ID, name: 'Practice walkout' });
  return database.db;
}

/** A player whose imported backtest covers the media storm alone, so lacks the type. */
async function profiled(db: Database, displayName: string): Promise<string> {
  const { id } = await insertUnmappedPlayer(db, { displayName });
  await insertImport(db, { request: await insertRequest(db, { playerId: id }) });
  return id;
}

/** The requests to do, and the journal entries that name a request. */
async function written(db: Database) {
  const requests = await db
    .select({
      id: backtestRequests.id,
      playerId: backtestRequests.playerId,
      kind: backtestRequests.kind,
      trigger: backtestRequests.trigger,
    })
    .from(backtestRequests)
    .where(eq(backtestRequests.status, 'to_do'));
  const journal = await db
    .select({ key: journalEntries.messageKey, request: journalEntries.backtestRequestId })
    .from(journalEntries)
    .where(isNotNull(journalEntries.backtestRequestId));
  return { requests, journal };
}

const NOTHING = { requests: [], journal: [] };

describe('acceptSheetSupplement', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  beforeEach(() => {
    harness.acceptSupplement.mockClear();
    harness.refresh.mockReset();
    harness.requireSession.mockReset();
    harness.requireSession.mockResolvedValue({
      ok: true,
      value: { id: 4, device: 'Phone', openedAt: AT, passwordStatus: 'chosen' },
    });
  });

  it('[BKT-05] [CL-BKT-25] creates and journals the supplement of the one player accepted, then reads the screen again', async () => {
    const db = await validatedType();
    const abel = await profiled(db, 'Abel Quinto');
    await profiled(db, 'Dario Penn');

    const state = await acceptSheetSupplement({ typeId: TYPE_ID, playerId: abel });

    const { requests, journal } = await written(db);
    const id = requests[0]?.id ?? 0;
    expect(requests).toStrictEqual([
      { id, playerId: abel, kind: 'supplement', trigger: 'type_validated' },
    ]);
    expect(journal).toStrictEqual([{ key: 'supplement_accepted', request: id }]);
    expect(state).toStrictEqual(SUCCEEDED);
    expect(harness.refresh).toHaveBeenCalledOnce();
  });

  it.each([
    // The type moved to validated before the request was made, or after it (CL-BKT-08).
    { offered: 'to wait for', validatedAt: AT - 2 * ONE_HOUR_MS },
    { offered: 'to update', validatedAt: AT },
  ])(
    '[BKT-05] [CL-BKT-26] creates and journals nothing for a player who has a request $offered since the screen was read, and reads the screen again',
    async ({ validatedAt }) => {
      const db = await validatedType();
      const abel = await profiled(db, 'Abel Quinto');
      const toDo = await insertRequest(db, {
        playerId: abel,
        overrides: { createdAt: new Date(AT - ONE_HOUR_MS) },
      });
      await db.insert(eventTypeStatusChanges).values({
        eventTypeId: TYPE_ID,
        fromStatus: 'proposed',
        toStatus: 'validated',
        changedAt: new Date(validatedAt),
      });

      const state = await acceptSheetSupplement({ typeId: TYPE_ID, playerId: abel });

      expect(state).toStrictEqual(SUCCEEDED);
      await expect(written(db)).resolves.toStrictEqual({
        requests: [{ id: toDo.id, playerId: abel, kind: 'initial', trigger: 'manual_action' }],
        journal: [],
      });
      expect(harness.refresh).toHaveBeenCalledOnce();
    },
  );

  it('[BKT-05] leaves neither the request nor the journal entry when a step after the acceptance throws', async () => {
    const db = await validatedType();
    const abel = await profiled(db, 'Abel Quinto');
    const { acceptSupplement } = await vi.importActual<typeof Backtests>('@/lib/backtests');
    let inside: Awaited<ReturnType<typeof written>> | undefined;
    harness.acceptSupplement.mockImplementationOnce(async (tx, acceptance) => {
      await acceptSupplement(tx, acceptance);
      inside = await written(tx);
      throw new Error('The step after the acceptance failed.');
    });

    await expect(acceptSheetSupplement({ typeId: TYPE_ID, playerId: abel })).rejects.toThrow(
      'The step after the acceptance failed.',
    );

    expect(inside?.journal).toHaveLength(1);
    await expect(written(db)).resolves.toStrictEqual(NOTHING);
    expect(harness.refresh).not.toHaveBeenCalled();
  });

  it('[BKT-05] refuses a player who is gone with its sentence and writes nothing', async () => {
    const db = await validatedType();

    await expect(
      acceptSheetSupplement({ typeId: TYPE_ID, playerId: GONE_PLAYER }),
    ).resolves.toStrictEqual(
      failed('This player is no longer followed. Open the players list to choose another.'),
    );

    await expect(written(db)).resolves.toStrictEqual(NOTHING);
    expect(harness.refresh).not.toHaveBeenCalled();
  });

  it('[BKT-05] refuses a withdrawn player with its sentence and writes nothing', async () => {
    const db = await validatedType();
    const abel = await profiled(db, 'Abel Quinto');
    await db
      .update(followedPlayers)
      .set({ status: 'withdrawn' })
      .where(eq(followedPlayers.id, abel));

    await expect(acceptSheetSupplement({ typeId: TYPE_ID, playerId: abel })).resolves.toStrictEqual(
      failed(
        "This player is withdrawn: no backtest request can be made for them. Put them back on the list from the player's page to request one.",
      ),
    );

    await expect(written(db)).resolves.toStrictEqual(NOTHING);
    expect(harness.refresh).not.toHaveBeenCalled();
  });

  it('[BKT-05] refuses a player for whom nothing is proposed with its sentence and writes nothing', async () => {
    const db = await validatedType();
    // A player with no imported backtest is proposed nothing (CL-BKT-26).
    const { id } = await insertUnmappedPlayer(db, { displayName: 'Ira Vale' });

    await expect(acceptSheetSupplement({ typeId: TYPE_ID, playerId: id })).resolves.toStrictEqual(
      failed(NOT_PROPOSED),
    );

    await expect(written(db)).resolves.toStrictEqual(NOTHING);
    expect(harness.refresh).not.toHaveBeenCalled();
  });

  it('[BKT-05] [CL-BKT-10] refuses the supplement of a player whose first NBA game comes after today', async () => {
    const db = await validatedType();
    const abel = await profiled(db, 'Abel Quinto');
    const games = await insertLeagueSeason(db, '2024-25');
    const [gameId = 0] = games.values();
    await db.insert(playerIndicators).values({
      playerId: abel,
      indicatorSeason: '2024-25',
      gamesPlayedThisSeason: 0,
      firstNbaGameId: gameId,
      firstNbaGameOn: '2026-11-21',
      computedAt: new Date(AT),
    });

    await expect(acceptSheetSupplement({ typeId: TYPE_ID, playerId: abel })).resolves.toStrictEqual(
      failed("The player's first NBA game comes after today, so there is nothing to research yet."),
    );

    await expect(written(db)).resolves.toStrictEqual(NOTHING);
    expect(harness.refresh).not.toHaveBeenCalled();
  });

  it.each([
    { target: 'no player identifier', bound: { typeId: TYPE_ID, playerId: 'abel' } },
    { target: 'no type', bound: { typeId: '', playerId: GONE_PLAYER } },
    { target: 'no object', bound: undefined },
  ])(
    '[BKT-05] refuses a target with $target as no longer proposed, and reads nothing',
    async ({ bound }) => {
      await expect(acceptSheetSupplement(bound)).resolves.toStrictEqual(failed(NOT_PROPOSED));

      expect(harness.requireSession).not.toHaveBeenCalled();
      expect(harness.acceptSupplement).not.toHaveBeenCalled();
    },
  );

  it('[TRV-58] sends a device without a session to the sheet, whose guard asks for the login, and writes nothing', async () => {
    const db = await validatedType();
    const abel = await profiled(db, 'Abel Quinto');
    harness.requireSession.mockResolvedValue({
      ok: false,
      error: { kind: 'log-in', redirect: '/login?next=%2Ftypes%2Fpractice-walkout', ended: null },
    });

    await expect(acceptSheetSupplement({ typeId: TYPE_ID, playerId: abel })).rejects.toStrictEqual(
      new Redirected('/types/practice-walkout'),
    );

    expect(harness.requireSession).toHaveBeenCalledExactlyOnceWith('/types/practice-walkout');
    await expect(written(db)).resolves.toStrictEqual(NOTHING);
  });

  it('[TRV-58] says that it could not do it, and writes nothing, when the session cannot be read', async () => {
    const db = await validatedType();
    const abel = await profiled(db, 'Abel Quinto');
    harness.requireSession.mockResolvedValue({
      ok: false,
      error: { kind: 'database-not-configured' },
    });

    await expect(acceptSheetSupplement({ typeId: TYPE_ID, playerId: abel })).resolves.toStrictEqual(
      failed(UNAVAILABLE),
    );

    await expect(written(db)).resolves.toStrictEqual(NOTHING);
  });

  it('says that it could not do it when no database is configured', async () => {
    // A preview with the fakes switch, the one valid Vercel configuration without a
    // database URL, on a server that has opened no database: `transaction()` itself finds none.
    vi.resetModules();
    vi.stubGlobal(Symbol.for('egoscope.db.opened-databases'), undefined);
    vi.stubEnv('VERCEL_ENV', 'preview');
    vi.stubEnv('EGOSCOPE_FAKES', 'all');
    const server = await import('./supplement-actions');

    await expect(
      server.acceptSheetSupplement({ typeId: TYPE_ID, playerId: GONE_PLAYER }),
    ).resolves.toStrictEqual(failed(UNAVAILABLE));
    expect(harness.refresh).not.toHaveBeenCalled();
  });
});
