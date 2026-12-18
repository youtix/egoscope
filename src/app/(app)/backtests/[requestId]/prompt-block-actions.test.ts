import { eq } from 'drizzle-orm';
import { refresh } from 'next/cache';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { requireSession } from '@/lib/auth';
import { backtestRequests, createTestDatabase, journalEntries } from '@/lib/db';
import { logger } from '@/lib/log';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertEventType,
  insertPlayer,
  insertRequest,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { recordPromptCopiedAction } from './prompt-block-actions';

import type { Database, getDb } from '@/lib/db';

const harness = vi.hoisted(() => ({ getDb: vi.fn<typeof getDb>() }));

vi.mock(import('@/lib/auth'), () => ({ requireSession: vi.fn() }));
vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDb: harness.getDb,
}));
vi.mock(import('@/lib/log'), () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock(import('next/cache'), async (importOriginal) => ({
  ...(await importOriginal()),
  refresh: vi.fn(),
}));

const AT = toEpochMs(Date.UTC(2026, 11, 9, 9));
const SESSION = {
  id: 4,
  device: 'Phone',
  openedAt: AT,
  passwordStatus: 'chosen',
} as const;
const NOT_RECORDED =
  'The prompt is copied, but its copy time was not recorded: copy it again to record it.';

/** A database of the test's own, with a request to do, which `getDb()` gives the action. */
async function servedRequest() {
  onTestFinished(installFakeClock(fixedClock(AT)));
  const database = await createTestDatabase();
  onTestFinished(database.close);
  harness.getDb.mockResolvedValue({ ok: true, db: database.db });
  const player = await insertPlayer(database.db);
  await insertEventType(database.db);
  const request = await insertRequest(database.db, { playerId: player.id });
  return { db: database.db, request };
}

/** What the digest of the redirect to `path` holds, whatever its type and status. */
function redirectTo(path: string): unknown {
  return expect.stringContaining(`;${path};`);
}

/** The identifiers of the requests that journal entries of a copy name (TRV-41). */
async function journaledCopies(db: Database): Promise<(number | null)[]> {
  const rows = await db
    .select({ backtestRequestId: journalEntries.backtestRequestId })
    .from(journalEntries)
    .where(eq(journalEntries.messageKey, 'backtest_prompt_copied'));
  return rows.map((row) => row.backtestRequestId);
}

/** The last copy instant of a request, as stored. */
async function lastCopiedAt(db: Database, requestId: number): Promise<Date | null | undefined> {
  const [row] = await db
    .select({ lastCopiedAt: backtestRequests.lastCopiedAt })
    .from(backtestRequests)
    .where(eq(backtestRequests.id, requestId));
  return row?.lastCopiedAt;
}

describe('recordPromptCopiedAction', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  beforeEach(() => {
    vi.mocked(requireSession).mockResolvedValue({ ok: true, value: SESSION });
  });

  it.each(['copied', 'shared'] as const)(
    '[IHM-39] [BKT-20] records the instant of a %s prompt, leaves the request to do and shows the screen again',
    async (outcome) => {
      const { db, request } = await servedRequest();

      await expect(recordPromptCopiedAction(request.id, outcome)).resolves.toStrictEqual({
        status: 'succeeded',
        message: 'Prompt copied',
      });

      expect(requireSession).toHaveBeenCalledExactlyOnceWith(`/backtests/${String(request.id)}`);
      await expect(lastCopiedAt(db, request.id)).resolves.toStrictEqual(new Date(AT));
      await expect(
        db
          .select({ status: backtestRequests.status })
          .from(backtestRequests)
          .where(eq(backtestRequests.id, request.id)),
      ).resolves.toStrictEqual([{ status: 'to_do' }]);
      expect(refresh).toHaveBeenCalledOnce();
    },
  );

  it.each(['copied', 'shared'] as const)(
    '[TRV-41] [BKT-20] journals exactly one copy of the request for a %s prompt',
    async (outcome) => {
      const { db, request } = await servedRequest();

      await recordPromptCopiedAction(request.id, outcome);

      await expect(journaledCopies(db)).resolves.toStrictEqual([request.id]);
    },
  );

  it('[CL-IHM-19] says that a request that no longer exists was not recorded, and records nothing', async () => {
    const { db, request } = await servedRequest();

    await expect(recordPromptCopiedAction(request.id + 1, 'copied')).resolves.toStrictEqual({
      status: 'failed',
      message: 'This request no longer exists, so the copy was not recorded.',
      fieldErrors: {},
    });

    await expect(lastCopiedAt(db, request.id)).resolves.toBeNull();
    expect(refresh).not.toHaveBeenCalled();
  });

  it.each([
    ['a canceled share', 1, 'share_canceled'],
    ['an unknown outcome', 1, 'printed'],
    ['no outcome', 1, undefined],
    ['an identifier of zero', 0, 'copied'],
    ['a negative identifier', -4, 'copied'],
    ['a fractional identifier', 1.5, 'copied'],
    ['an identifier beyond the column', 2_147_483_648, 'copied'],
    ['an identifier written as text', '1', 'copied'],
  ])('[IHM-39] refuses %s before any session check or write', async (_name, requestId, outcome) => {
    const { db, request } = await servedRequest();

    await expect(recordPromptCopiedAction(requestId, outcome)).resolves.toStrictEqual({
      status: 'failed',
      message: NOT_RECORDED,
      fieldErrors: {},
    });

    expect(requireSession).not.toHaveBeenCalled();
    await expect(lastCopiedAt(db, request.id)).resolves.toBeNull();
    expect(refresh).not.toHaveBeenCalled();
  });

  it('[IHM-39] accepts the largest identifier of the column', async () => {
    await servedRequest();

    await expect(recordPromptCopiedAction(2_147_483_647, 'copied')).resolves.toMatchObject({
      status: 'failed',
      message: 'This request no longer exists, so the copy was not recorded.',
    });
  });

  it('[IHM-10] sends a device without an open session to the login page of the request, and records nothing', async () => {
    const { db, request } = await servedRequest();
    const logIn = '/log-in?next=%2Fbacktests%2F7';
    vi.mocked(requireSession).mockResolvedValue({
      ok: false,
      error: { kind: 'log-in', redirect: logIn, ended: null },
    });

    await expect(recordPromptCopiedAction(request.id, 'copied')).rejects.toMatchObject({
      digest: redirectTo(logIn),
    });

    await expect(lastCopiedAt(db, request.id)).resolves.toBeNull();
    expect(refresh).not.toHaveBeenCalled();
  });

  it('[TRV-57] sends a device whose account keeps its initial password to the choice of a new one', async () => {
    const { db, request } = await servedRequest();
    vi.mocked(requireSession).mockResolvedValue({
      ok: false,
      error: { kind: 'choose-password', redirect: '/choose-password' },
    });

    await expect(recordPromptCopiedAction(request.id, 'copied')).rejects.toMatchObject({
      digest: redirectTo('/choose-password'),
    });

    await expect(lastCopiedAt(db, request.id)).resolves.toBeNull();
  });

  it('[IHM-39] records nothing and tells that it failed when the server cannot check sessions', async () => {
    const { db, request } = await servedRequest();
    vi.mocked(requireSession).mockResolvedValue({
      ok: false,
      error: { kind: 'database-not-configured' },
    });

    await expect(recordPromptCopiedAction(request.id, 'copied')).resolves.toMatchObject({
      status: 'failed',
      message: NOT_RECORDED,
    });

    await expect(lastCopiedAt(db, request.id)).resolves.toBeNull();
    expect(logger.error).toHaveBeenCalledOnce();
  });

  it('[IHM-39] tells that it failed when the database is not configured', async () => {
    harness.getDb.mockResolvedValue({ ok: false, error: { kind: 'database-not-configured' } });

    await expect(recordPromptCopiedAction(1, 'copied')).resolves.toMatchObject({
      status: 'failed',
      message: NOT_RECORDED,
    });

    expect(logger.error).toHaveBeenCalledOnce();
    expect(refresh).not.toHaveBeenCalled();
  });

  it('[IHM-39] tells that it failed, instead of throwing, when the write itself fails', async () => {
    const { db, request } = await servedRequest();
    vi.spyOn(db, 'transaction').mockRejectedValueOnce(new Error('connection lost'));

    await expect(recordPromptCopiedAction(request.id, 'copied')).resolves.toMatchObject({
      status: 'failed',
      message: NOT_RECORDED,
    });

    expect(logger.error).toHaveBeenCalledOnce();
    expect(refresh).not.toHaveBeenCalled();
  });
});
