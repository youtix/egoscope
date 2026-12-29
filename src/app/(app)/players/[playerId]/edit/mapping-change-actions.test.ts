import { asc } from 'drizzle-orm';
import { refresh } from 'next/cache';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { requireSession } from '@/lib/auth';
import {
  calendarDerivationRequests,
  createTestDatabase,
  fetchQueueItems,
  journalEntries,
  mappingCandidates,
  recalculationJobs,
  serveTestDatabase,
  statsSourceMappings,
} from '@/lib/db';
import { storeDirectory } from '@/lib/games';
import { err, ok } from '@/lib/result';
import { requestRun } from '@/lib/scheduler';
import { createFakeStatsSource, statsSource } from '@/lib/stats-source';
import { DATABASE_TEST_TIMEOUT_MS, insertLeagueSeason, insertPlayer } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { reopenMapping } from './mapping-change-actions';

import type { Database, Transaction } from '@/lib/db';
import type { Result } from '@/lib/result';

/** What `redirect()` throws in these tests: its message is the address it sends to. */
class Redirected extends Error {}

// The session check is proven by @/lib/auth; a run that the action would ask for is watched.
vi.mock(import('@/lib/auth'), async (importOriginal) => ({
  ...(await importOriginal()),
  requireSession: vi.fn(),
}));
vi.mock(import('@/lib/scheduler'), async (importOriginal) => ({
  ...(await importOriginal()),
  requestRun: vi.fn(),
}));
// The source is the shared fake, so that a history asked for by mistake would queue its seasons.
vi.mock(import('@/lib/stats-source'), async (importOriginal) => ({
  ...(await importOriginal()),
  statsSource: vi.fn(),
}));
// Set by the test whose transaction finds no database, as a server without one would; the
// transaction of every other test is the real one.
const nextTransaction = vi.hoisted(() => ({ finds: true }));
vi.mock(import('@/lib/db'), async (importOriginal) => {
  const original = await importOriginal();
  return {
    ...original,
    transaction: async <T, E>(work: (tx: Transaction) => Promise<Result<T, E>>) => {
      if (nextTransaction.finds) {
        return original.transaction(work);
      }
      nextTransaction.finds = true;
      return err({ kind: 'database-not-configured' } as const);
    },
  };
});
vi.mock(import('next/cache'), async (importOriginal) => ({
  ...(await importOriginal()),
  refresh: vi.fn(),
}));
vi.mock(import('next/navigation'), async (importOriginal) => ({
  ...(await importOriginal()),
  redirect: (to: string) => {
    throw new Redirected(to);
  },
}));

// Wednesday 25 November 2026, 10:30 Paris time.
const NOW = toEpochMs(Date.UTC(2026, 10, 25, 9, 30));
const CALL_WINDOW_MS = 60_000;
const SEASON = '2025-26';
const UNKNOWN_PLAYER = '0f6c2a4e-8b1d-4c3f-9a7e-5d2b1c0e9fff';

/** Stores the directory of the season as the fake source serves it. */
async function storeSeasonDirectory(db: Database): Promise<void> {
  await insertLeagueSeason(db, SEASON);
  const read = await createFakeStatsSource().getSeasonPlayers(
    { deadline: toEpochMs(NOW + CALL_WINDOW_MS), signal: new AbortController().signal },
    { season: SEASON, knownVersion: null },
  );
  if (!read.ok || read.value.kind !== 'read') {
    throw new Error('The fake source did not answer.');
  }
  const { data: entries } = read.value;
  await db.transaction(async (tx) => storeDirectory(tx, { season: SEASON, entries }));
}

/** The mapping of the one player followed, its candidates, the work recorded and the journal. */
async function written(db: Database) {
  const mappings = await db.select().from(statsSourceMappings);
  const candidates = await db.select().from(mappingCandidates).orderBy(asc(mappingCandidates.id));
  const journal = await db.select().from(journalEntries).orderBy(asc(journalEntries.id));
  return {
    mapping: mappings.map(({ status, sourcePlayerRef }) => [status, sourcePlayerRef]),
    candidates: candidates.map(({ sourcePlayerRef }) => sourcePlayerRef),
    recalculations: await db.$count(recalculationJobs),
    derivations: await db.$count(calendarDerivationRequests),
    queued: await db.$count(fetchQueueItems),
    changed: journal.filter(({ messageKey }) => messageKey === 'mapping_changed').length,
  };
}

describe('reopenMapping', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let playerId: string;

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(NOW)));
    const database = await createTestDatabase();
    onTestFinished(database.close);
    onTestFinished(serveTestDatabase(database));
    db = database.db;
    vi.mocked(statsSource).mockReturnValue({ ok: true, source: createFakeStatsSource() });
    vi.mocked(requireSession).mockResolvedValue(
      ok({ id: 4, device: 'Phone', openedAt: NOW, passwordStatus: 'chosen' }),
    );
    vi.mocked(refresh).mockClear();
    vi.mocked(requestRun).mockClear();
    await storeSeasonDirectory(db);
    const player = await insertPlayer(db, { source: 'p02' });
    playerId = player.id;
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[JOU-12] [CL-JOU-11] makes the mapping to establish again with the candidates found now, and recalculates, derives, queues and runs nothing', async () => {
    const answer = await reopenMapping(playerId);

    expect(answer).toStrictEqual({});
    expect(await written(db)).toStrictEqual({
      mapping: [['to_establish', null]],
      candidates: ['p02', 'p03'],
      recalculations: 0,
      derivations: 0,
      queued: 0,
      changed: 1,
    });
    expect(refresh).toHaveBeenCalledOnce();
    expect(requestRun).toHaveBeenCalledTimes(0);
  });

  it('[JOU-12] [CL-IHM-19] says that a player without a mapping no longer exists, and changes nothing', async () => {
    const before = await written(db);

    const answer = await reopenMapping(UNKNOWN_PLAYER);

    expect(answer).toStrictEqual({ message: 'This item no longer exists' });
    expect(await written(db)).toStrictEqual(before);
    expect(refresh).toHaveBeenCalledTimes(0);
    expect(requestRun).toHaveBeenCalledTimes(0);
  });

  it('[TRV-58] sends a device without a session back to the screen, and changes nothing', async () => {
    vi.mocked(requireSession).mockResolvedValue(
      err({ kind: 'log-in', redirect: `/login?next=/players/${playerId}/edit`, ended: null }),
    );
    const before = await written(db);

    await expect(reopenMapping(playerId)).rejects.toThrow(
      new Redirected(`/players/${playerId}/edit`),
    );

    expect(await written(db)).toStrictEqual(before);
    expect(vi.mocked(requireSession).mock.lastCall).toStrictEqual([`/players/${playerId}/edit`]);
  });

  it('says that the app cannot save the change now when no database is configured', async () => {
    nextTransaction.finds = false;

    await expect(reopenMapping(playerId)).resolves.toStrictEqual({
      message: 'The app cannot save this identity right now: try again in a few minutes.',
    });
    expect(refresh).toHaveBeenCalledTimes(0);
  });
});
