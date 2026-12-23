import { refresh } from 'next/cache';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { requireSession } from '@/lib/auth';
import { createTestDatabase, events, recalculationJobs } from '@/lib/db';
import { withdrawnEventCount } from '@/lib/events';
import { requestRun } from '@/lib/scheduler';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertPlayer,
  insertRequest,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';
import { withdrawEvent } from '@/lib/withdrawal';

import { withdrawEventAction } from './actions';

import type { Database, getDb } from '@/lib/db';

// The database that `getDb()` gives the action, and what `redirect()` throws in these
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
vi.mock(import('next/cache'), async (importOriginal) => ({
  ...(await importOriginal()),
  refresh: vi.fn(),
}));
vi.mock(import('@/lib/auth'), async (importOriginal) => ({
  ...(await importOriginal()),
  requireSession: vi.fn(),
}));
vi.mock(import('@/lib/scheduler'), async (importOriginal) => ({
  ...(await importOriginal()),
  requestRun: vi.fn(),
}));
// The real withdrawal, which one test answers as if another device had been faster.
vi.mock(import('@/lib/withdrawal'), async (importOriginal) => {
  const original = await importOriginal();
  return { ...original, withdrawEvent: vi.fn(original.withdrawEvent) };
});

const AT = toEpochMs(Date.UTC(2026, 10, 26, 9));
const GONE = { status: 'failed', message: 'This item no longer exists', fieldErrors: {} };
const UNAVAILABLE = {
  status: 'failed',
  message: 'The app cannot withdraw this event right now: try again in a few minutes.',
  fieldErrors: {},
};
const UNKNOWN_EVENT = 999;
// What the withdrawal, the run request and the refresh did, in order.
const steps: string[] = [];

/** A database of the test's own, which the action reaches through `getDb()`, and an open session. */
async function servedDatabase(): Promise<Database> {
  onTestFinished(installFakeClock(fixedClock(AT)));
  const database = await createTestDatabase();
  onTestFinished(database.close);
  steps.length = 0;
  vi.mocked(requestRun).mockImplementation(async (db, _registry, task) => {
    const left = await db.select({ id: events.id }).from(events);
    steps.push(`${task} requested with ${String(left.length)} event left`);
    return { ok: true, deferred: false };
  });
  vi.mocked(refresh).mockImplementation(() => {
    steps.push('refreshed');
  });
  harness.getDb.mockResolvedValue({ ok: true, db: database.db });
  vi.mocked(requireSession).mockResolvedValue({
    ok: true,
    value: { id: 4, device: 'Phone', openedAt: AT, passwordStatus: 'chosen' },
  });
  return database.db;
}

/** Two historical media storms of the first invented player: the one to withdraw, and another. */
async function twoEvents(db: Database) {
  const player = await insertPlayer(db);
  await insertEventType(db);
  const request = await insertRequest(db, { playerId: player.id });
  const origin = await insertImport(db, { request });
  const own = { playerId: player.id, originImportId: origin.id };
  const event = await insertHistoricalEvent(db, own);
  const other = await insertHistoricalEvent(db, {
    ...own,
    overrides: { referenceDateOn: '2025-01-14' },
  });
  return { player, event, other };
}

/** The identifiers of the events left. */
async function eventIds(db: Database): Promise<readonly number[]> {
  const left = await db.select({ id: events.id }).from(events);
  return left.map(({ id }) => id);
}

describe('withdrawEventAction', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[DSN-26] [DSN-28] [IHM-68] [CL-SEN-16] withdraws the event alone, then requests the recalculation, then drops the pages that show it, and answers the player’s page', async () => {
    const db = await servedDatabase();
    const { player, event, other } = await twoEvents(db);

    await expect(withdrawEventAction(event.id)).resolves.toStrictEqual({
      status: 'withdrawn',
      outcome: { deletedCount: 0, refused: [], unreachable: [] },
      playerPath: `/players/${player.id}`,
    });

    await expect(eventIds(db)).resolves.toStrictEqual([other.id]);
    await expect(withdrawnEventCount(db)).resolves.toBe(1);
    await expect(
      db.select({ cause: recalculationJobs.cause }).from(recalculationJobs),
    ).resolves.toHaveLength(1);
    expect(steps).toStrictEqual(['recalculation requested with 1 event left', 'refreshed']);
  });

  it.each([UNKNOWN_EVENT, 0, 1.5])(
    '[CL-DSN-05] answers that %s, which is no event, no longer exists, and requests nothing',
    async (target) => {
      const db = await servedDatabase();
      const { event, other } = await twoEvents(db);

      await expect(withdrawEventAction(target)).resolves.toStrictEqual(GONE);

      await expect(eventIds(db)).resolves.toStrictEqual([event.id, other.id]);
      expect(steps).toStrictEqual([]);
    },
  );

  it('refuses a target that is no identifier before it asks for the session', async () => {
    await servedDatabase();

    await expect(withdrawEventAction(0)).resolves.toStrictEqual(GONE);

    expect(requireSession).not.toHaveBeenCalled();
  });

  it('[CL-DSN-05] answers that the event no longer exists when another device withdrew it meanwhile, and requests nothing', async () => {
    const db = await servedDatabase();
    const { event } = await twoEvents(db);
    vi.mocked(withdrawEvent).mockResolvedValueOnce({
      ok: false,
      error: { kind: 'no_longer_exists' },
    });

    await expect(withdrawEventAction(event.id)).resolves.toStrictEqual(GONE);

    expect(steps).toStrictEqual([]);
  });

  it('[TRV-58] sends a device without a session to the login page, and withdraws nothing', async () => {
    const db = await servedDatabase();
    const { event, other } = await twoEvents(db);
    vi.mocked(requireSession).mockResolvedValue({
      ok: false,
      error: { kind: 'log-in', redirect: '/log-in?next=%2Fevents%2F1%2Fwithdraw', ended: null },
    });

    await expect(withdrawEventAction(event.id)).rejects.toMatchObject({
      to: '/log-in?next=%2Fevents%2F1%2Fwithdraw',
    });

    expect(requireSession).toHaveBeenCalledExactlyOnceWith(`/events/${String(event.id)}/withdraw`);
    await expect(eventIds(db)).resolves.toStrictEqual([event.id, other.id]);
    expect(steps).toStrictEqual([]);
  });

  it('[IHM-55] says that the app cannot withdraw right now while it cannot read the session or the database', async () => {
    const db = await servedDatabase();
    const { event, other } = await twoEvents(db);
    vi.mocked(requireSession).mockResolvedValueOnce({
      ok: false,
      error: { kind: 'database-not-configured' },
    });
    await expect(withdrawEventAction(event.id)).resolves.toStrictEqual(UNAVAILABLE);

    harness.getDb.mockResolvedValue({ ok: false, error: { kind: 'database-not-configured' } });
    await expect(withdrawEventAction(event.id)).resolves.toStrictEqual(UNAVAILABLE);

    await expect(eventIds(db)).resolves.toStrictEqual([event.id, other.id]);
    expect(steps).toStrictEqual([]);
  });
});
