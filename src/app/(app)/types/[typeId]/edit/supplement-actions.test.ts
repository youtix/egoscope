import { eq, isNotNull } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  backtestRequests,
  createTestDatabase,
  followedPlayers,
  journalEntries,
  playerIndicators,
  serveTestDatabase,
  typeSheetVersions,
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

import { acceptProposedSupplement } from './supplement-actions';

import type { Database } from '@/lib/db';
import type { record as Record } from '@/lib/journal';

const { requireSession, refresh, record, transaction } = vi.hoisted(() => ({
  requireSession: vi.fn(),
  refresh: vi.fn(),
  record: vi.fn<typeof Record>(),
  transaction: vi.fn(),
}));
vi.mock(import('@/lib/auth'), async (importOriginal) => ({
  ...(await importOriginal()),
  requireSession,
}));
vi.mock(import('next/cache'), async (importOriginal) => ({
  ...(await importOriginal()),
  refresh,
}));
// The real journal, watched, so that a test can make the last step of an acceptance fail.
vi.mock(import('@/lib/journal'), async (importOriginal) => {
  const actual = await importOriginal();
  record.mockImplementation(actual.record);
  return { ...actual, record };
});
// The real transaction, watched, so that a test can leave the server without a database.
vi.mock(import('@/lib/db'), async (importOriginal) => {
  const actual = await importOriginal();
  transaction.mockImplementation(actual.transaction);
  return { ...actual, transaction };
});

// Friday 20 November 2026, 9:00 Paris time.
const AT = toEpochMs(Date.UTC(2026, 10, 20, 8));
const TYPE_ID = 'practice-walkout';
const PERIODS = [{ eventTypeId: TYPE_ID, startOn: '2023-10-24', endOn: '2026-11-08' }];
const GONE_PLAYER = '6f1c2a4e-9b7d-4c3a-8e5f-1a2b3c4d5e6f';
const NOT_PROPOSED =
  'This supplement is no longer proposed. Reload the page to see what is proposed now.';

/** A served database that holds the validated type, broadened at its version 2. */
async function broadenedType(): Promise<Database> {
  onTestFinished(installFakeClock(fixedClock(AT)));
  const database = await createTestDatabase();
  onTestFinished(database.close);
  onTestFinished(serveTestDatabase(database));
  const { db } = database;
  await insertEventType(db, { id: TYPE_ID, name: 'Practice walkout' });
  await db.insert(typeSheetVersions).values({
    eventTypeId: TYPE_ID,
    versionNumber: 2,
    kind: 'substantive_change',
    substantiveScope: 'broadens',
    isBroadening: true,
    content: { name: 'Practice walkout' },
  });
  return db;
}

/** A player whose imported backtest covered the type under its version 1, by identifier. */
async function profiled(db: Database, displayName: string): Promise<string> {
  const { id } = await insertUnmappedPlayer(db, { displayName });
  const request = await insertRequest(db, { playerId: id, types: PERIODS });
  await insertImport(db, { request, covered: PERIODS });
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

describe('acceptProposedSupplement', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  beforeEach(() => {
    refresh.mockReset();
    requireSession.mockReset();
    requireSession.mockResolvedValue({
      ok: true,
      value: { id: 4, device: 'Phone', openedAt: AT, passwordStatus: 'chosen' },
    });
  });

  it('[BKT-05] [TAX-24] [CL-BKT-25] creates and journals the supplement of the one player accepted, and answers its request without reading the screen again', async () => {
    const db = await broadenedType();
    const abel = await profiled(db, 'Abel Quinto');
    await profiled(db, 'Dario Penn');

    const state = await acceptProposedSupplement(TYPE_ID, abel);

    const { requests, journal } = await written(db);
    const id = requests[0]?.id ?? 0;
    expect(requests).toStrictEqual([
      { id, playerId: abel, kind: 'supplement', trigger: 'type_broadened' },
    ]);
    expect(journal).toStrictEqual([{ key: 'supplement_accepted', request: id }]);
    // The imports of the two players took the references 1 and 2.
    expect(state).toStrictEqual({
      status: 'answered',
      action: 'created',
      request: { href: `/backtests/${String(id)}`, reference: 'REQ-2026-0003' },
    });
    expect(refresh).not.toHaveBeenCalled();
  });

  it('[BKT-05] [CL-BKT-26] gives back the request to do that the player already has, and creates no second one', async () => {
    const db = await broadenedType();
    const abel = await profiled(db, 'Abel Quinto');
    const toDo = await insertRequest(db, { playerId: abel, types: PERIODS });

    await expect(acceptProposedSupplement(TYPE_ID, abel)).resolves.toStrictEqual({
      status: 'answered',
      action: 'wait',
      request: { href: `/backtests/${String(toDo.id)}`, reference: toDo.reference },
    });
    await expect(written(db)).resolves.toMatchObject({ requests: [{ id: toDo.id }], journal: [] });
  });

  it('[BKT-05] creates no request when its journal entry cannot be written, the two being one transaction', async () => {
    const db = await broadenedType();
    const abel = await profiled(db, 'Abel Quinto');
    record.mockRejectedValueOnce(new Error('The journal failed.'));

    await expect(acceptProposedSupplement(TYPE_ID, abel)).rejects.toThrow('The journal failed.');
    await expect(written(db)).resolves.toStrictEqual(NOTHING);
  });

  it('[BKT-05] [CL-BKT-10] [CL-BKT-25] refuses each acceptance that cannot be, with its sentence, and writes nothing', async () => {
    const db = await broadenedType();
    const unprofiled = await insertUnmappedPlayer(db, { displayName: 'Nico Ferrand' });
    const withdrawn = await profiled(db, 'Dario Penn');
    await db
      .update(followedPlayers)
      .set({ status: 'withdrawn' })
      .where(eq(followedPlayers.id, withdrawn));
    const rookie = await profiled(db, 'Zeke Marlow');
    const games = await insertLeagueSeason(db, '2024-25');
    const [gameId = 0] = games.values();
    await db.insert(playerIndicators).values({
      playerId: rookie,
      indicatorSeason: '2024-25',
      gamesPlayedThisSeason: 0,
      firstNbaGameId: gameId,
      firstNbaGameOn: '2026-11-21',
      computedAt: new Date(AT),
    });

    const answers = [
      await acceptProposedSupplement(TYPE_ID, GONE_PLAYER),
      await acceptProposedSupplement(TYPE_ID, withdrawn),
      await acceptProposedSupplement(TYPE_ID, unprofiled.id),
      await acceptProposedSupplement('no-such-type', rookie),
      await acceptProposedSupplement(TYPE_ID, rookie),
      await acceptProposedSupplement(TYPE_ID, 'no-uuid'),
      await acceptProposedSupplement(undefined, rookie),
    ];

    expect(answers).toStrictEqual(
      [
        'This player is no longer followed. Open the players list to choose another.',
        'This player is withdrawn, so nothing can be requested for him. Reactivate him first.',
        NOT_PROPOSED,
        NOT_PROPOSED,
        "The player's first NBA game comes after today, so there is nothing to research yet.",
        NOT_PROPOSED,
        NOT_PROPOSED,
      ].map((message) => ({ status: 'refused', message })),
    );
    await expect(written(db)).resolves.toStrictEqual(NOTHING);
  });

  it('[TRV-14] says that nothing could be done when the server has no database', async () => {
    transaction.mockResolvedValueOnce({ ok: false, error: { kind: 'database-not-configured' } });

    await expect(acceptProposedSupplement(TYPE_ID, GONE_PLAYER)).resolves.toStrictEqual({
      status: 'refused',
      message: 'The app could not do this now. Try again, and if it fails again, try later.',
    });
  });

  it('[TRV-58] sends a device without an open session back to the edit screen, and writes nothing', async () => {
    const db = await broadenedType();
    const abel = await profiled(db, 'Abel Quinto');
    requireSession.mockResolvedValue({
      ok: false,
      error: { kind: 'no_session', redirect: '/login' },
    });

    await expect(acceptProposedSupplement(TYPE_ID, abel)).rejects.toThrow('NEXT_REDIRECT');

    expect(requireSession).toHaveBeenCalledExactlyOnceWith('/types/practice-walkout/edit');
    await expect(written(db)).resolves.toStrictEqual(NOTHING);
  });
});
