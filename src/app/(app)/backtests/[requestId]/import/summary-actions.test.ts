import { asc, eq } from 'drizzle-orm';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { acceptSupplement } from '@/lib/backtests';
import {
  backtestRequests,
  backtestRequestTypes,
  createTestDatabase,
  eventTypeStatusChanges,
  followedPlayers,
  journalEntries,
  playerIndicators,
  serveTestDatabase,
} from '@/lib/db';
import { err, ok } from '@/lib/result';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertEventType,
  insertImport,
  insertLeagueSeason,
  insertPlayer,
  insertRequest,
  MEDIA_STORM,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { acceptImportSupplement } from './summary-actions';

import type { AcceptanceState, AcceptanceTarget } from './summary-actions';
import type { requireSession as RequireSession } from '@/lib/auth';
import type { Database } from '@/lib/db';

const { requireSession } = vi.hoisted(() => ({ requireSession: vi.fn<typeof RequireSession>() }));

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
vi.mock(import('@/lib/auth'), () => ({ requireSession }));
// The real acceptance, watched, so that a test sees whether the action reached it.
vi.mock(import('@/lib/backtests'), async (importOriginal) => {
  const original = await importOriginal();
  return { ...original, acceptSupplement: vi.fn(original.acceptSupplement) };
});

// Friday 20 November 2026, 09:00 in Paris: the owner's day of every acceptance is the 20th.
const AT = toEpochMs(Date.UTC(2026, 10, 20, 8));
const FEUD = 'public-feud';
const FIRST_GAME_ON = '2023-10-24';
const UNKNOWN_PLAYER = '0b7a6f2e-3c4d-4e5f-8a9b-0c1d2e3f4a5b';
const NOT_PROPOSED =
  'This supplement is no longer proposed. Reload the page to see what is proposed now.';
const PLAYER_NOT_FOUND =
  'This player is no longer followed. Open the players list to choose another.';
const PLAYER_WITHDRAWN =
  'This player is withdrawn, so nothing can be requested for him. Reactivate him first.';
const CAREER_NOT_STARTED =
  "The player's first NBA game comes after today, so there is nothing to research yet.";
const UNAVAILABLE = 'The app could not do this now. Try again, and if it fails again, try later.';

const refused = (message: string): AcceptanceState => ({ status: 'refused', message });
const november = (day: number) => new Date(Date.UTC(2026, 10, day, 9));

/** An open session, at a fixed instant. */
function openSession(): void {
  onTestFinished(installFakeClock(fixedClock(AT)));
  vi.mocked(acceptSupplement).mockClear();
  requireSession
    .mockReset()
    .mockResolvedValue(ok({ id: 4, device: 'Phone', openedAt: AT, passwordStatus: 'chosen' }));
}

/**
 * A database of the test's own, which the action reaches, and a player whose import covered
 * the storm to `stormEnd` and the feud up to the request's day, 2 November.
 */
async function servedImport(stormEnd = '2026-06-30') {
  openSession();
  const database = await createTestDatabase();
  onTestFinished(database.close);
  onTestFinished(serveTestDatabase(database));
  const { db } = database;
  await insertEventType(db);
  await insertEventType(db, { id: FEUD, name: 'Public feud' });
  const player = await insertPlayer(db);
  const games = await insertLeagueSeason(db, '2024-25');
  const [gameId = 0] = games.values();
  await db.insert(playerIndicators).values({
    playerId: player.id,
    indicatorSeason: '2024-25',
    gamesPlayedThisSeason: 0,
    firstNbaGameId: gameId,
    firstNbaGameOn: FIRST_GAME_ON,
    computedAt: new Date(AT),
  });
  const storm = { eventTypeId: MEDIA_STORM, startOn: FIRST_GAME_ON, endOn: '2026-11-02' };
  const feud = { ...storm, eventTypeId: FEUD };
  const request = await insertRequest(db, {
    playerId: player.id,
    types: [storm, feud],
    overrides: { createdAt: november(2) },
  });
  const covered = [{ ...storm, endOn: stormEnd }, feud];
  const saved = await insertImport(db, { request, covered, importedAt: november(3) });
  const target: AcceptanceTarget = { requestId: request.id, playerId: player.id };
  return { db, saved, storm, feud, target };
}

/** Everything that an acceptance could write: the requests, their types and the journal. */
async function written(db: Database) {
  return {
    requests: await db.select().from(backtestRequests).orderBy(asc(backtestRequests.id)),
    types: await db.select().from(backtestRequestTypes).orderBy(asc(backtestRequestTypes.id)),
    journal: await db.select().from(journalEntries).orderBy(asc(journalEntries.id)),
  };
}

describe('acceptImportSupplement', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[BKT-06] [IMP-35] [CL-BKT-07] creates the supplement, each type from its first uncovered day to today, and leads to it', async () => {
    const { db, saved, target } = await servedImport();

    const answer = acceptImportSupplement(target);
    await Promise.allSettled([answer]);

    const { requests, types } = await written(db);
    const [, supplement, ...others] = requests;
    await expect(answer).rejects.toHaveProperty('to', `/backtests/${String(supplement?.id)}`);
    expect(supplement).toMatchObject({
      playerId: target.playerId,
      kind: 'supplement',
      trigger: 'incomplete_import',
      triggerImportId: saved.id,
      status: 'to_do',
      createdOn: '2026-11-20',
    });
    const asked = types
      .filter((type) => type.backtestRequestId === supplement?.id)
      .map((type) => [type.eventTypeId, type.periodStartOn, type.periodEndOn]);
    expect({ asked, others }).toStrictEqual({
      asked: [
        [MEDIA_STORM, '2026-07-01', '2026-11-20'],
        [FEUD, '2026-11-03', '2026-11-20'],
      ],
      others: [],
    });
    expect(requireSession).toHaveBeenCalledExactlyOnceWith(
      `/backtests/${String(target.requestId)}/import`,
    );
  });

  it.each(['wait', 'update'] as const)(
    '[BKT-07] [CL-BKT-26] leads to the request to do that the player already has, unchanged, when the offer is "%s"',
    async (action) => {
      const { db, storm, feud, target } = await servedImport();
      const toDo = await insertRequest(db, {
        playerId: target.playerId,
        types: action === 'wait' ? [storm, feud] : [feud],
        overrides: { kind: 'supplement', createdAt: november(5) },
      });
      // The storm, validated after the request to do, joins it by an update when it lacks it.
      await db.insert(eventTypeStatusChanges).values({
        eventTypeId: MEDIA_STORM,
        changedAt: november(10),
        fromStatus: 'proposed',
        toStatus: 'validated',
      });
      const before = await written(db);

      await expect(acceptImportSupplement(target)).rejects.toHaveProperty(
        'to',
        `/backtests/${String(toDo.id)}`,
      );

      const [answer] = vi.mocked(acceptSupplement).mock.results;
      await expect(answer?.value).resolves.toMatchObject({ value: [{ action }] });
      await expect(written(db)).resolves.toStrictEqual(before);
    },
  );

  it('[BKT-06] [BKT-07] refuses an unknown player, a withdrawn one and a proposal that no longer stands, each with its sentence and nothing written', async () => {
    const { db, target } = await servedImport('2026-11-02');
    const before = await written(db);
    // His only import covers all that its request planned.
    await expect(acceptImportSupplement(target)).resolves.toStrictEqual(refused(NOT_PROPOSED));
    await expect(
      acceptImportSupplement({ ...target, playerId: UNKNOWN_PLAYER }),
    ).resolves.toStrictEqual(refused(PLAYER_NOT_FOUND));
    await db
      .update(followedPlayers)
      .set({ status: 'withdrawn' })
      .where(eq(followedPlayers.id, target.playerId));
    await expect(acceptImportSupplement(target)).resolves.toStrictEqual(refused(PLAYER_WITHDRAWN));

    await expect(written(db)).resolves.toStrictEqual(before);
  });

  it.each([
    [
      'a career that has not started',
      { ok: false, error: 'career_not_started' },
      CAREER_NOT_STARTED,
    ],
    ['an answer that names no request', { ok: true, value: [] }, NOT_PROPOSED],
  ] as const)('[BKT-06] says why nothing was created for %s', async (_name, answer, message) => {
    // Neither can come from this proposal, which is not derived without a day to research.
    const { db, target } = await servedImport();
    const before = await written(db);
    vi.mocked(acceptSupplement).mockResolvedValueOnce(answer);

    await expect(acceptImportSupplement(target)).resolves.toStrictEqual(refused(message));
    await expect(written(db)).resolves.toStrictEqual(before);
  });

  it.each([
    ['a request number of zero', { requestId: 0, playerId: UNKNOWN_PLAYER }],
    ['a request number that no request has', { requestId: 1.5, playerId: UNKNOWN_PLAYER }],
    ['a player that is no identifier', { requestId: 1, playerId: 'not-a-player' }],
    ['another field', { requestId: 1, playerId: UNKNOWN_PLAYER, proposal: 'type' }],
  ])('[BKT-06] refuses %s before anything is read', async (_name, target) => {
    openSession();

    await expect(acceptImportSupplement(target)).resolves.toStrictEqual(refused(NOT_PROPOSED));
    expect(requireSession).not.toHaveBeenCalled();
    expect(acceptSupplement).not.toHaveBeenCalled();
  });

  it.each([
    ['log-in', { kind: 'log-in', redirect: '/log-in?next=%2Fbacktests', ended: null }],
    ['choose-password', { kind: 'choose-password', redirect: '/choose-password' }],
  ] as const)(
    '[BKT-06] [TRV-58] sends a device to %s without an open session, with nothing created',
    async (_name, refusal) => {
      const { db, target } = await servedImport();
      const before = await written(db);
      requireSession.mockResolvedValue(err(refusal));

      await expect(acceptImportSupplement(target)).rejects.toHaveProperty('to', refusal.redirect);

      expect(acceptSupplement).not.toHaveBeenCalled();
      await expect(written(db)).resolves.toStrictEqual(before);
    },
  );

  it('[BKT-06] [TRV-58] creates nothing when the server cannot check the session', async () => {
    const { db, target } = await servedImport();
    const before = await written(db);
    requireSession.mockResolvedValue(err({ kind: 'database-not-configured' }));

    await expect(acceptImportSupplement(target)).resolves.toStrictEqual(refused(UNAVAILABLE));

    expect(acceptSupplement).not.toHaveBeenCalled();
    await expect(written(db)).resolves.toStrictEqual(before);
  });
  it('[BKT-06] says that the app cannot do it now on a server without a database', async () => {
    openSession();
    // A preview with the fakes switch: the one valid Vercel configuration without a URL.
    vi.stubEnv('VERCEL_ENV', 'preview');
    vi.stubEnv('EGOSCOPE_FAKES', 'all');
    onTestFinished(() => {
      vi.unstubAllEnvs();
      vi.resetModules();
    });
    // The environment is read once, when it loads: the action is loaded afresh.
    vi.resetModules();
    const fresh = await import('./summary-actions');

    await expect(
      fresh.acceptImportSupplement({ requestId: 1, playerId: UNKNOWN_PLAYER }),
    ).resolves.toStrictEqual(refused(UNAVAILABLE));
    expect(requireSession).toHaveBeenCalledExactlyOnceWith('/backtests/1/import');
  });
});
