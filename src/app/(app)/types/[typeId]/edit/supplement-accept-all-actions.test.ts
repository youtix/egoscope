import assert from 'node:assert/strict';

import { eq, isNotNull } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  backtestRequests,
  createTestDatabase,
  eventTypeStatusChanges,
  journalEntries,
  playerIndicators,
  serveTestDatabase,
  typeSheetVersions,
} from '@/lib/db';
import { record } from '@/lib/journal';
import { paths } from '@/lib/navigation';
import { err, ok } from '@/lib/result';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertEventType,
  insertImport,
  insertLeagueSeason,
  insertRequest,
  insertUnmappedPlayer,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { acceptAllProposedSupplements } from './supplement-accept-all-actions';

import type { Database } from '@/lib/db';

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
vi.mock(import('next/cache'), async (importOriginal) => ({ ...(await importOriginal()), refresh }));
vi.mock(import('next/navigation'), async (importOriginal) => ({
  ...(await importOriginal()),
  redirect: (to: string) => {
    throw new Redirected(to);
  },
}));
// The real journal, watched, so that a test can have its second write fail.
vi.mock(import('@/lib/journal'), async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, record: vi.fn(actual.record) };
});

// Friday 20 November 2026, 9:00 Paris time.
const AT = toEpochMs(Date.UTC(2026, 10, 20, 8));
const ONE_HOUR_MS = 3_600_000;
const TOMORROW = '2026-11-21';
const TYPE_ID = 'practice-walkout';
const PERIODS = [{ eventTypeId: TYPE_ID, startOn: '2023-10-24', endOn: '2026-11-08' }];
const SESSION = { id: 4, device: 'Phone', openedAt: AT, passwordStatus: 'chosen' } as const;
const NOT_PROPOSED = {
  status: 'refused',
  message: 'These supplements are no longer proposed. Reload the page to see what is proposed now.',
};

describe('acceptAllProposedSupplements', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  // The type is validated, then broadened at its version 2.
  beforeEach(async () => {
    vi.clearAllMocks();
    onTestFinished(installFakeClock(fixedClock(AT)));
    const database = await createTestDatabase();
    onTestFinished(database.close);
    onTestFinished(serveTestDatabase(database));
    db = database.db;
    requireSession.mockResolvedValue(ok(SESSION));
    await insertEventType(db);
    await insertEventType(db, { id: TYPE_ID, name: 'Practice walkout' });
    await db.insert(eventTypeStatusChanges).values({
      eventTypeId: TYPE_ID,
      changedAt: new Date(AT - 2 * ONE_HOUR_MS),
      fromStatus: 'proposed',
      toStatus: 'validated',
    });
    await db.insert(typeSheetVersions).values({
      eventTypeId: TYPE_ID,
      versionNumber: 2,
      kind: 'substantive_change',
      substantiveScope: 'broadens',
      isBroadening: true,
      createdAt: new Date(AT - ONE_HOUR_MS),
      content: { name: 'Practice walkout' },
    });
  }, DATABASE_TEST_TIMEOUT_MS);

  /** A player whose imported backtest covered the type under its version 1, by identifier. */
  async function profiled(displayName: string): Promise<string> {
    const { id } = await insertUnmappedPlayer(db, { displayName });
    const request = await insertRequest(db, { playerId: id, types: PERIODS });
    await insertImport(db, { request, covered: PERIODS });
    return id;
  }

  /** The first NBA game of each of `players`, tomorrow for the owner (CL-BKT-10). */
  async function startTomorrow(players: readonly string[]): Promise<void> {
    const games = await insertLeagueSeason(db, '2024-25');
    const [gameId = 0] = games.values();
    await db.insert(playerIndicators).values(
      players.map((playerId) => ({
        playerId,
        indicatorSeason: '2024-25',
        gamesPlayedThisSeason: 0,
        firstNbaGameId: gameId,
        firstNbaGameOn: TOMORROW,
        computedAt: new Date(AT),
      })),
    );
  }

  /** The requests to do, by identifier, and the journal entries that name a request. */
  async function written() {
    const requests = await db
      .select({
        id: backtestRequests.id,
        reference: backtestRequests.reference,
        playerId: backtestRequests.playerId,
        trigger: backtestRequests.trigger,
      })
      .from(backtestRequests)
      .where(eq(backtestRequests.status, 'to_do'))
      .orderBy(backtestRequests.id);
    const journal = await db
      .select({ key: journalEntries.messageKey, request: journalEntries.backtestRequestId })
      .from(journalEntries)
      .where(isNotNull(journalEntries.backtestRequestId))
      .orderBy(journalEntries.id);
    return { requests, journal };
  }

  const NOTHING = { requests: [], journal: [] };

  it('[BKT-05] [TAX-24] [CL-BKT-25] [CL-BKT-26] creates and journals one supplement for each player who has none to do, and answers the request of every player served without reading the screen again', async () => {
    const abel = await profiled('Abel Quinto');
    const dario = await profiled('Dario Penn');
    // A request older than the validation, without the type, can take it; one that holds the
    // type under its version 1 cannot.
    const nico = await profiled('Nico Ferrand');
    const updated = await insertRequest(db, {
      playerId: nico,
      overrides: { createdAt: new Date(AT - 3 * ONE_HOUR_MS) },
    });
    const zeke = await profiled('Zeke Marlow');
    const waited = await insertRequest(db, { playerId: zeke, types: PERIODS });

    const answer = await acceptAllProposedSupplements(TYPE_ID);

    const { requests, journal } = await written();
    const created = requests.filter(({ playerId }) => playerId === abel || playerId === dario);
    expect(requests).toHaveLength(4);
    expect(created).toMatchObject([
      { playerId: abel, trigger: 'type_broadened' },
      { playerId: dario, trigger: 'type_broadened' },
    ]);
    expect(journal).toStrictEqual(
      created.map(({ id }) => ({ key: 'supplement_accepted', request: id })),
    );
    const linkTo = ({ id, reference }: { id: number; reference: string }) => ({
      href: paths.request(id),
      reference,
    });
    expect(answer).toStrictEqual({
      status: 'answered',
      served: [
        ...created.map((request) => ({
          playerId: request.playerId,
          action: 'created',
          request: linkTo(request),
        })),
        { playerId: nico, action: 'update', request: linkTo(updated) },
        { playerId: zeke, action: 'wait', request: linkTo(waited) },
      ],
      playersLeft: [],
    });
    expect(refresh).not.toHaveBeenCalled();
    expect(requireSession).toHaveBeenCalledExactlyOnceWith(paths.editTypeSheet(TYPE_ID));
  });

  it('[BKT-05] leaves no request and no journal entry, that of the first player included, when the second creation fails', async () => {
    await profiled('Abel Quinto');
    await profiled('Dario Penn');
    // The real write for the first player, then a failure.
    const write = vi.mocked(record).getMockImplementation();
    assert.ok(write);
    vi.mocked(record)
      .mockImplementationOnce(write)
      .mockRejectedValueOnce(new Error('The journal failed.'));

    await expect(acceptAllProposedSupplements(TYPE_ID)).rejects.toThrow('The journal failed.');

    expect(record).toHaveBeenCalledTimes(2);
    await expect(written()).resolves.toStrictEqual(NOTHING);
  });

  it('[BKT-05] [CL-BKT-10] leaves out the players whose first NBA game comes after today, names them, and serves the others', async () => {
    const abel = await profiled('Abel Quinto');
    const rookies = [await profiled('Dario Penn'), await profiled('Zeke Marlow')];
    await startTomorrow(rookies);

    const answer = await acceptAllProposedSupplements(TYPE_ID);

    expect(answer).toMatchObject({
      status: 'answered',
      served: [{ playerId: abel, action: 'created' }],
      playersLeft: rookies,
    });
    await expect(written()).resolves.toMatchObject({
      requests: [{ playerId: abel }],
      journal: [{ key: 'supplement_accepted' }],
    });
  });

  it('[BKT-05] [CL-BKT-10] refuses, and writes nothing, when the first NBA game of every player comes after today', async () => {
    await startTomorrow([await profiled('Abel Quinto'), await profiled('Dario Penn')]);

    await expect(acceptAllProposedSupplements(TYPE_ID)).resolves.toStrictEqual({
      status: 'refused',
      message:
        'The first NBA game of each of these players comes after today, so there is nothing to research yet.',
    });
    await expect(written()).resolves.toStrictEqual(NOTHING);
  });

  it('[BKT-05] refuses, and writes nothing, when no player is left to serve', async () => {
    await insertUnmappedPlayer(db, { displayName: 'Abel Quinto' });

    await expect(acceptAllProposedSupplements(TYPE_ID)).resolves.toStrictEqual(NOT_PROPOSED);
    await expect(written()).resolves.toStrictEqual(NOTHING);
  });

  it('[BKT-05] answers a target that names no type once the session is checked, without reading anything', async () => {
    await profiled('Abel Quinto');
    const opened = vi.spyOn(db, 'transaction');

    // A Server Action is a public endpoint, which can be sent anything.
    const answers = [
      await acceptAllProposedSupplements(''),
      await acceptAllProposedSupplements({ typeId: TYPE_ID }),
    ];

    expect(answers).toStrictEqual([NOT_PROPOSED, NOT_PROPOSED]);
    expect(requireSession).toHaveBeenCalledTimes(2);
    expect(opened).toHaveBeenCalledTimes(0);
    await expect(written()).resolves.toStrictEqual(NOTHING);
  });

  it.each([
    ['does not hold a session', { kind: 'log-in', redirect: '/log-in', ended: null }],
    ['cannot have its session checked', { kind: 'database-not-configured' }],
  ])(
    '[TRV-58] [BKT-05] sends a device that %s back to the edit screen, whose guard asks it to log in, and writes nothing',
    async (_case, error) => {
      await profiled('Abel Quinto');
      requireSession.mockResolvedValue(err(error));

      await expect(acceptAllProposedSupplements(TYPE_ID)).rejects.toStrictEqual(
        new Redirected(paths.editTypeSheet(TYPE_ID)),
      );

      expect(requireSession).toHaveBeenCalledExactlyOnceWith(paths.editTypeSheet(TYPE_ID));
      await expect(written()).resolves.toStrictEqual(NOTHING);
    },
  );

  it('[BKT-05] answers that the app cannot do this now when no database is configured', async () => {
    // A preview with the fakes switch: the one valid Vercel configuration without a database URL.
    vi.resetModules();
    vi.stubEnv('VERCEL_ENV', 'preview');
    vi.stubEnv('EGOSCOPE_FAKES', 'all');
    const fresh = await import('./supplement-accept-all-actions');

    await expect(fresh.acceptAllProposedSupplements(TYPE_ID)).resolves.toStrictEqual({
      status: 'refused',
      message: 'The app could not do this now. Try again, and if it fails again, try later.',
    });
  });
});
