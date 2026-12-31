import { eq } from 'drizzle-orm';
import { refresh } from 'next/cache';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { z } from 'zod';

import { requireSession } from '@/lib/auth';
import {
  backtestRequests,
  cases,
  createTestDatabase,
  events,
  followedPlayers,
  recalculationJobs,
} from '@/lib/db';
import { withdrawnEventCount } from '@/lib/events';
import { get, reactivate, withdraw } from '@/lib/players';
import { requestRun } from '@/lib/scheduler';
import { registry } from '@/lib/tasks';
import { applySeed, DATABASE_TEST_TIMEOUT_MS, setOwnerParam } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';
import { deletePlayerData } from '@/lib/withdrawal';

import { deletePlayerDataAction } from './actions';

import type { Database, getDb } from '@/lib/db';
import type { Registry } from '@/lib/scheduler';

// The database that `getDb()` gives the action, what runs before a setting is read, which one
// test makes fail, the server's log, and what `redirect()` throws in these tests: the address
// it sends the device to.
const harness = vi.hoisted(() => ({
  getDb: vi.fn<typeof getDb>(),
  beforeSetting: vi.fn<() => Promise<void>>(),
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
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
vi.mock(import('@/lib/log'), () => ({ logger: harness.logger }));
vi.mock(import('@/lib/params'), async (importOriginal) => {
  const original = await importOriginal();
  return {
    ...original,
    getParam: async (db, key) => {
      await harness.beforeSetting();
      return original.getParam(db, key);
    },
  };
});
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
// The real deletion, whose Telegram outcome one test chooses.
vi.mock(import('@/lib/withdrawal'), async (importOriginal) => {
  const original = await importOriginal();
  return { ...original, deletePlayerData: vi.fn(original.deletePlayerData) };
});

const AT = toEpochMs(Date.UTC(2026, 10, 26, 9));
const INSTANCE = 'own-player-to-delete';
const KEY = '5c1e90b7d2';
const OTHER_KEY = 'a83f04e6c9';
const writtenSchema = z.object({ player: z.object({ id: z.string() }) });
const DELETED = {
  status: 'deleted',
  outcome: { deletedCount: 0, refused: [], unreachable: [] },
  zone: 'Europe/Paris',
};
const GONE = { status: 'gone' };
const UNAVAILABLE = {
  status: 'failed',
  message: "The app cannot delete this player's data right now: try again in a few minutes.",
  fieldErrors: {},
};
// What an instance holds: a player with two events, their two cases and two requests.
const ALL_ROWS = { players: 1, events: 2, cases: 2, requests: 2 };
const NO_ROWS = { players: 0, events: 0, cases: 0, requests: 0 };
// One past the last version that the column of `followed_players` holds, which a query refuses.
const PAST_LAST_VERSION = 2_147_483_648;
// What the run request and the refresh did, in order.
const steps: string[] = [];

/** A database of the test's own, which the action reaches through `getDb()`, and an open session. */
async function servedDatabase(): Promise<Database> {
  onTestFinished(installFakeClock(fixedClock(AT)));
  const database = await createTestDatabase();
  onTestFinished(database.close);
  steps.length = 0;
  vi.mocked(requestRun).mockImplementation(async (db, _registry, task) => {
    const left = await db.select({ id: events.id }).from(events);
    steps.push(`${task} requested with ${String(left.length)} events left`);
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

/** Writes the instance `key`, and gives its paused player. */
async function pausedPlayer(db: Database, key = KEY): Promise<string> {
  const seed = await applySeed(db, { scenarios: [INSTANCE], instance: key });
  return writtenSchema.parse(seed.ok ? seed.value.written[INSTANCE] : seed.error).player.id;
}

/** The version of the player `playerId`, which a screen opened now would show. */
async function versionOf(db: Database, playerId: string): Promise<number> {
  const player = await get(db, playerId);
  return player?.rowVersion ?? 0;
}

/** Makes `change` of the status of the player `playerId`, and gives their new version. */
async function changed(
  db: Database,
  playerId: string,
  change: typeof withdraw | typeof reactivate,
): Promise<number> {
  const expectedVersion = await versionOf(db, playerId);
  await expect(
    db.transaction(async (tx) => change(tx, playerId, { expectedVersion })),
  ).resolves.toMatchObject({ ok: true });
  return versionOf(db, playerId);
}

/** A withdrawn player with two events, and the version that the deletion screen shows. */
async function withdrawnPlayer(db: Database) {
  const playerId = await pausedPlayer(db);
  return { playerId, version: await changed(db, playerId, withdraw) };
}

/** How many rows of each kind that the screen counts the player `playerId` has. */
async function rowsOf(db: Database, playerId: string) {
  return {
    players: await db.$count(followedPlayers, eq(followedPlayers.id, playerId)),
    events: await db.$count(events, eq(events.playerId, playerId)),
    cases: await db.$count(cases, eq(cases.playerId, playerId)),
    requests: await db.$count(backtestRequests, eq(backtestRequests.playerId, playerId)),
  };
}

/** The scope and the cause of each recalculation recorded. */
const jobs = async (db: Database) =>
  db
    .select({ scope: recalculationJobs.scope, cause: recalculationJobs.cause })
    .from(recalculationJobs);

/** Expects that an attempt deleted nothing of the player `playerId`, and started nothing. */
async function expectNothingDone(db: Database, playerId: string): Promise<void> {
  await expect(rowsOf(db, playerId)).resolves.toStrictEqual(ALL_ROWS);
  await expect(withdrawnEventCount(db)).resolves.toBe(0);
  expect(steps).toStrictEqual([]);
}

/** Every line that the action logged, of any level. */
const logged = () => Object.values(harness.logger).flatMap((method) => method.mock.calls);

const taskKeys = (tasks: Registry): readonly string[] => tasks.map(({ key }) => key);

/**
 * The runs requested, each with whether it asked `db`: a comparison of the databases
 * themselves would, once it fails, print them whole until the memory runs out.
 */
function runsRequested(db: Database) {
  return vi.mocked(requestRun).mock.calls.map(([asked, tasks, task]) => ({
    isOnServedDatabase: asked === db,
    tasks: taskKeys(tasks),
    task,
  }));
}

describe('deletePlayerDataAction', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[CA-JOU-16] [JOU-24] deletes the withdrawn player with their events, cases and requests, and no other player, counts the events and records the full recalculation', async () => {
    const db = await servedDatabase();
    const { playerId, version } = await withdrawnPlayer(db);
    const other = await pausedPlayer(db, OTHER_KEY);
    const before = { deleted: await rowsOf(db, playerId), jobs: await jobs(db) };

    await expect(deletePlayerDataAction(playerId, version)).resolves.toStrictEqual(DELETED);

    expect([before.deleted, await rowsOf(db, playerId)]).toStrictEqual([ALL_ROWS, NO_ROWS]);
    await expect(rowsOf(db, other)).resolves.toStrictEqual(ALL_ROWS);
    await expect(withdrawnEventCount(db)).resolves.toBe(2);
    await expect(jobs(db)).resolves.toStrictEqual([
      ...before.jobs,
      { scope: 'full', cause: 'recalculation' },
    ]);
  });

  it('[CA-JOU-16] [CL-SEN-16] requests the recalculation once, when none of the player’s events is left, then drops the pages that show them', async () => {
    const db = await servedDatabase();
    const { playerId, version } = await withdrawnPlayer(db);

    await deletePlayerDataAction(playerId, version);

    expect(steps).toStrictEqual(['recalculation requested with 0 events left', 'refreshed']);
    expect(runsRequested(db)).toStrictEqual([
      { isOnServedDatabase: true, tasks: taskKeys(registry()), task: 'recalculation' },
    ]);
  });

  it('[CL-TEL-09] answers what the deletion says of the messages already sent, with the zone of the settings, and logs nothing', async () => {
    const db = await servedDatabase();
    const { playerId, version } = await withdrawnPlayer(db);
    await setOwnerParam(db, 'display.timeZone', 'America/New_York');
    const outcome = { deletedCount: 2, refused: [{ sentAt: AT, isDigest: true }], unreachable: [] };
    vi.mocked(deletePlayerData).mockResolvedValueOnce({ ok: true, value: outcome });

    await expect(deletePlayerDataAction(playerId, version)).resolves.toStrictEqual({
      status: 'deleted',
      outcome,
      zone: 'America/New_York',
    });
    expect(logged()).toStrictEqual([]);
  });

  it('[CL-TEL-09] [JOU-24] reads the zone before the erasure, so that a reading that fails deletes nothing', async () => {
    const db = await servedDatabase();
    const { playerId, version } = await withdrawnPlayer(db);
    harness.beforeSetting.mockRejectedValueOnce(new Error('The settings cannot be read.'));

    await expect(deletePlayerDataAction(playerId, version)).rejects.toThrow(
      'The settings cannot be read.',
    );

    expect(deletePlayerData).toHaveBeenCalledTimes(0);
    await expectNothingDone(db, playerId);
  });

  it.each([
    { ok: true, deferred: true },
    { ok: false, error: { kind: 'inactive_task' } },
  ] as const)(
    '[JOU-24] tells the result whatever the run request answers, since the data are gone: %j',
    async (run) => {
      const db = await servedDatabase();
      const { playerId, version } = await withdrawnPlayer(db);
      vi.mocked(requestRun).mockResolvedValue(run);

      await expect(deletePlayerDataAction(playerId, version)).resolves.toStrictEqual(DELETED);

      await expect(rowsOf(db, playerId)).resolves.toStrictEqual(NO_ROWS);
      expect(steps).toStrictEqual(['refreshed']);
    },
  );

  it('[CA-JOU-15] [CL-SEN-16] refuses an active player, even at a stale version, and a paused one, with their status, and starts nothing', async () => {
    const db = await servedDatabase();
    const playerId = await pausedPlayer(db);
    const pausedVersion = await versionOf(db, playerId);
    await expect(deletePlayerDataAction(playerId, pausedVersion)).resolves.toStrictEqual({
      status: 'not_withdrawn',
      playerStatus: 'paused',
    });

    await changed(db, playerId, reactivate);
    await expect(deletePlayerDataAction(playerId, pausedVersion)).resolves.toStrictEqual({
      status: 'not_withdrawn',
      playerStatus: 'active',
    });

    await expectNothingDone(db, playerId);
  });

  it('[CL-IHM-18] [CL-SEN-16] refuses a stale version with the name, the status and the version of the player as they now stand, nothing else, and starts nothing', async () => {
    const db = await servedDatabase();
    const { playerId, version } = await withdrawnPlayer(db);

    await expect(deletePlayerDataAction(playerId, version - 1)).resolves.toStrictEqual({
      status: 'changed_elsewhere',
      message:
        'This changed on another device or in a scheduled task. Your input is kept below: compare it with the current version, then save again.',
      current: { displayName: `Corwin Tallis ${KEY}`, status: 'withdrawn', rowVersion: version },
    });

    await expectNothingDone(db, playerId);
  });

  it('[CL-IHM-19] [CL-SEN-16] answers that the player is gone to a second deletion, which counts and starts nothing more', async () => {
    const db = await servedDatabase();
    const { playerId, version } = await withdrawnPlayer(db);
    await deletePlayerDataAction(playerId, version);
    const jobsBefore = await jobs(db);
    steps.length = 0;

    await expect(deletePlayerDataAction(playerId, version)).resolves.toStrictEqual(GONE);

    await expect(withdrawnEventCount(db)).resolves.toBe(2);
    await expect(jobs(db)).resolves.toStrictEqual(jobsBefore);
    expect(steps).toStrictEqual([]);
  });

  it.each([0, -1, 1.5, NaN, PAST_LAST_VERSION])(
    'answers that the player is gone to the version %s, before the session and the database, and deletes nothing',
    async (version) => {
      const db = await servedDatabase();
      const { playerId } = await withdrawnPlayer(db);

      await expect(deletePlayerDataAction(playerId, version)).resolves.toStrictEqual(GONE);

      expect(requireSession).not.toHaveBeenCalled();
      expect(harness.getDb).not.toHaveBeenCalled();
      await expectNothingDone(db, playerId);
    },
  );

  it.each(['', 'corwin-tallis', '0f6c2a4e-8b1d-4c3f-9a7e-5d2b1c0e9fff/edit'])(
    '[CL-IHM-19] answers that the player is gone to the identifier "%s", before the session and the database',
    async (playerId) => {
      await expect(deletePlayerDataAction(playerId, 1)).resolves.toStrictEqual(GONE);

      expect(requireSession).not.toHaveBeenCalled();
      expect(harness.getDb).not.toHaveBeenCalled();
    },
  );

  it('[TRV-58] sends a device without a session to the login page, before the database, and deletes nothing', async () => {
    const db = await servedDatabase();
    const { playerId, version } = await withdrawnPlayer(db);
    const login = `/log-in?next=%2Fplayers%2F${playerId}%2Fdelete`;
    vi.mocked(requireSession).mockResolvedValue({
      ok: false,
      error: { kind: 'log-in', redirect: login, ended: null },
    });

    await expect(deletePlayerDataAction(playerId, version)).rejects.toMatchObject({ to: login });

    expect(requireSession).toHaveBeenCalledExactlyOnceWith(`/players/${playerId}/delete`);
    expect(harness.getDb).not.toHaveBeenCalled();
    await expectNothingDone(db, playerId);
  });

  it('[JOU-24] says that the app cannot delete right now while it cannot check the session or reach the database, logs why, and deletes nothing', async () => {
    const db = await servedDatabase();
    const { playerId, version } = await withdrawnPlayer(db);
    vi.mocked(requireSession).mockResolvedValueOnce({
      ok: false,
      error: { kind: 'initial-password-missing' },
    });
    await expect(deletePlayerDataAction(playerId, version)).resolves.toStrictEqual(UNAVAILABLE);

    harness.getDb.mockResolvedValue({ ok: false, error: { kind: 'database-not-configured' } });
    await expect(deletePlayerDataAction(playerId, version)).resolves.toStrictEqual(UNAVAILABLE);

    expect(harness.logger.error.mock.calls).toStrictEqual([
      ["A player's data could not be deleted.", { cause: 'initial-password-missing' }],
      ["A player's data could not be deleted.", { cause: 'database-not-configured' }],
    ]);
    await expectNothingDone(db, playerId);
  });
});
