import assert from 'node:assert/strict';

import { and, eq, isNotNull } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  backtestRequests,
  createTestDatabase,
  eventTypeStatusChanges,
  journalEntries,
  playerIndicators,
  serveTestDatabase,
} from '@/lib/db';
import { record } from '@/lib/journal';
import { paths } from '@/lib/navigation';
import { err, ok } from '@/lib/result';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertEventType,
  insertImport,
  insertLeagueSeason,
  insertPlayer,
  insertRequest,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { acceptAllSheetSupplements } from './supplement-accept-all-actions';

import type { Database } from '@/lib/db';
import type { LeaguePlayer, PlayerRow } from '@/lib/testing';

// The session check, the refresh of the screen and the redirect are replaced. The write of the
// journal is the real one, watched, so that a test can have it fail.
const { requireSession, refresh } = vi.hoisted(() => ({
  requireSession: vi.fn(),
  refresh: vi.fn(),
}));

/** What `redirect()` throws in these tests: the address it sends the device to. */
class Redirected extends Error {
  readonly to: string;

  constructor(to: string) {
    super(`Redirected to ${to}`);
    this.to = to;
  }
}

vi.mock(import('@/lib/auth'), async (importOriginal) => ({
  ...(await importOriginal()),
  requireSession,
}));
vi.mock(import('@/lib/journal'), async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, record: vi.fn(actual.record) };
});
vi.mock(import('next/cache'), async (importOriginal) => ({ ...(await importOriginal()), refresh }));
vi.mock(import('next/navigation'), async (importOriginal) => ({
  ...(await importOriginal()),
  redirect: (to: string) => {
    throw new Redirected(to);
  },
}));

// 10:00 UTC on 11 November 2026, the 11th in Paris, the owner's zone by default.
const NOW = toEpochMs(Date.UTC(2026, 10, 11, 10));
const ONE_HOUR_MS = 3_600_000;
const TOMORROW = '2026-11-12';
const TYPE = 'contract-dispute';
const SCREEN = paths.typeSheet(TYPE);
const SESSION = { id: 4, device: 'Phone', openedAt: NOW, passwordStatus: 'chosen' } as const;
const SUCCEEDED = { status: 'succeeded' };
const NOT_PROPOSED = {
  status: 'failed',
  message: 'These supplements are no longer proposed. Reload the page to see what is proposed now.',
};
const UNAVAILABLE = {
  status: 'failed',
  message: 'The app could not do this now. Try again, and if it fails again, try later.',
};

describe('acceptAllSheetSupplements', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    vi.clearAllMocks();
    onTestFinished(installFakeClock(fixedClock(NOW)));
    const database = await createTestDatabase();
    onTestFinished(database.close);
    onTestFinished(serveTestDatabase(database));
    db = database.db;
    requireSession.mockResolvedValue(ok(SESSION));
    await insertEventType(db);
    await insertEventType(db, { id: TYPE, name: 'Contract dispute' });
  }, DATABASE_TEST_TIMEOUT_MS);

  /** A profiled player, whose imported request lacks the type (BKT-05). */
  async function profiled(source: LeaguePlayer): Promise<PlayerRow> {
    const player = await insertPlayer(db, { source });
    await insertImport(db, { request: await insertRequest(db, { playerId: player.id }) });
    return player;
  }

  /** A profiled player who also has a request to do, created at the instant `createdAt`. */
  async function requesting(source: LeaguePlayer, createdAt: number): Promise<PlayerRow> {
    const player = await profiled(source);
    const overrides = { kind: 'supplement', createdAt: new Date(createdAt) } as const;
    await insertRequest(db, { playerId: player.id, overrides });
    return player;
  }

  /** The first NBA game of each of `players`, tomorrow for the owner (CL-BKT-10). */
  async function startTomorrow(players: readonly PlayerRow[]): Promise<void> {
    const games = await insertLeagueSeason(db, '2024-25');
    const [gameId = 0] = games.values();
    await db.insert(playerIndicators).values(
      players.map(({ id }) => ({
        playerId: id,
        indicatorSeason: '2024-25',
        gamesPlayedThisSeason: 0,
        firstNbaGameId: gameId,
        firstNbaGameOn: TOMORROW,
        computedAt: new Date(NOW),
      })),
    );
  }

  /** The requests to do of `player`, whole. */
  async function toDo(player: PlayerRow) {
    return db
      .select()
      .from(backtestRequests)
      .where(and(eq(backtestRequests.playerId, player.id), eq(backtestRequests.status, 'to_do')));
  }

  /** The keys of the journal entries that name a request of `player`. */
  async function journalOf(player: PlayerRow): Promise<readonly string[]> {
    const entries = await db
      .select({ key: journalEntries.messageKey })
      .from(journalEntries)
      .innerJoin(backtestRequests, eq(journalEntries.backtestRequestId, backtestRequests.id))
      .where(eq(backtestRequests.playerId, player.id));
    return entries.map(({ key }) => key);
  }

  /** What a refusal leaves: no request to do, no entry of one, the screen not read again. */
  async function expectNothingWritten(): Promise<void> {
    const requests = await db
      .select()
      .from(backtestRequests)
      .where(eq(backtestRequests.status, 'to_do'));
    const entries = await db
      .select()
      .from(journalEntries)
      .where(isNotNull(journalEntries.backtestRequestId));
    expect([requests, entries]).toStrictEqual([[], []]);
    expect(refresh).not.toHaveBeenCalled();
  }

  it('[BKT-05] reads the sheet again once the acceptance is committed, on the session of the sheet', async () => {
    await profiled('p01');

    await acceptAllSheetSupplements(TYPE);

    expect(refresh).toHaveBeenCalledOnce();
    expect(requireSession).toHaveBeenCalledExactlyOnceWith(SCREEN);
  });

  it('[BKT-05] [CL-BKT-25] [CL-BKT-26] creates one journaled supplement for each player who has none to do, and leaves the request to update and the one to wait for as they were', async () => {
    const a = await profiled('p01');
    const b = await profiled('p02');
    // The type was validated between the two requests to do: only the first can take it.
    const updating = await requesting('p03', NOW - 2 * ONE_HOUR_MS);
    const waiting = await requesting('p04', NOW);
    await db.insert(eventTypeStatusChanges).values({
      eventTypeId: TYPE,
      changedAt: new Date(NOW - ONE_HOUR_MS),
      fromStatus: 'proposed',
      toStatus: 'validated',
    });
    const before = [await toDo(updating), await toDo(waiting)];

    const state = await acceptAllSheetSupplements(TYPE);

    expect(state).toStrictEqual(SUCCEEDED);
    expect([await toDo(a), await toDo(b)]).toMatchObject([
      [{ kind: 'supplement', trigger: 'type_validated' }],
      [{ kind: 'supplement', trigger: 'type_validated' }],
    ]);
    expect([await toDo(updating), await toDo(waiting)]).toStrictEqual(before);
    const players = [a, b, updating, waiting];
    expect(await Promise.all(players.map(async (player) => journalOf(player)))).toStrictEqual([
      ['supplement_accepted'],
      ['supplement_accepted'],
      [],
      [],
    ]);
  });

  it('[BKT-05] leaves no request and no journal entry, that of the first player included, when the second creation fails', async () => {
    await profiled('p01');
    await profiled('p02');
    // The real write for the first player, then a failure.
    const write = vi.mocked(record).getMockImplementation();
    assert.ok(write);
    vi.mocked(record)
      .mockImplementationOnce(write)
      .mockRejectedValueOnce(new Error('The journal is out of reach.'));

    await expect(acceptAllSheetSupplements(TYPE)).rejects.toThrow('The journal is out of reach.');

    expect(record).toHaveBeenCalledTimes(2);
    await expectNothingWritten();
  });

  it('[BKT-05] [CL-BKT-10] leaves out a player whose first NBA game comes after today, and serves the others', async () => {
    const a = await profiled('p01');
    const later = await profiled('p02');
    await startTomorrow([later]);

    const state = await acceptAllSheetSupplements(TYPE);

    expect(state).toStrictEqual(SUCCEEDED);
    expect([await toDo(a), await toDo(later)]).toMatchObject([[{ kind: 'supplement' }], []]);
    expect([await journalOf(a), await journalOf(later)]).toStrictEqual([
      ['supplement_accepted'],
      [],
    ]);
  });

  it('[BKT-05] [CL-BKT-10] refuses, and writes nothing, when the first NBA game of every player comes after today', async () => {
    await startTomorrow([await profiled('p01'), await profiled('p02')]);

    const state = await acceptAllSheetSupplements(TYPE);

    expect(state).toStrictEqual({
      status: 'failed',
      message:
        'The first NBA game of each of these players comes after today, so there is nothing to research yet.',
    });
    await expectNothingWritten();
  });

  it('[BKT-05] refuses, and writes nothing, when no player is left to serve', async () => {
    await insertPlayer(db, { source: 'p04' });

    expect(await acceptAllSheetSupplements(TYPE)).toStrictEqual(NOT_PROPOSED);
    await expectNothingWritten();
  });

  it('[BKT-05] answers a target that names no type without reading anything', async () => {
    await profiled('p01');
    const opened = vi.spyOn(db, 'transaction');

    // A Server Action is a public endpoint, which can be sent anything.
    const states = [
      await acceptAllSheetSupplements(''),
      await acceptAllSheetSupplements({ typeId: TYPE }),
    ];

    expect(states).toStrictEqual([NOT_PROPOSED, NOT_PROPOSED]);
    expect(requireSession).not.toHaveBeenCalled();
    expect(opened).toHaveBeenCalledTimes(0);
    await expectNothingWritten();
  });

  it('[TRV-58] [BKT-05] sends a device without a session back to the sheet, whose guard asks it to log in, and writes nothing', async () => {
    await profiled('p01');
    requireSession.mockResolvedValue(err({ kind: 'log-in', redirect: '/log-in', ended: null }));

    await expect(acceptAllSheetSupplements(TYPE)).rejects.toStrictEqual(new Redirected(SCREEN));

    expect(requireSession).toHaveBeenCalledExactlyOnceWith(SCREEN);
    await expectNothingWritten();
  });

  it('[BKT-05] answers that the app cannot do this now when the session cannot be checked', async () => {
    await profiled('p01');
    requireSession.mockResolvedValue(err({ kind: 'database-not-configured' }));

    expect(await acceptAllSheetSupplements(TYPE)).toStrictEqual(UNAVAILABLE);
    await expectNothingWritten();
  });

  it('[BKT-05] answers that the app cannot do this now when no database is configured', async () => {
    // A preview with the fakes switch: the one valid Vercel configuration without a database URL.
    vi.resetModules();
    vi.stubEnv('VERCEL_ENV', 'preview');
    vi.stubEnv('EGOSCOPE_FAKES', 'all');
    const fresh = await import('./supplement-accept-all-actions');

    expect(await fresh.acceptAllSheetSupplements(TYPE)).toStrictEqual(UNAVAILABLE);
    expect(refresh).not.toHaveBeenCalled();
  });
});
