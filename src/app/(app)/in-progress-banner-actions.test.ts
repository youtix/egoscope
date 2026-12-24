import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { hideInProgressBanner, inProgress } from '@/lib/backtests';
import { backtestRequests, createTestDatabase, getDb, serveTestDatabase } from '@/lib/db';
import { getUiSetting, setParam } from '@/lib/params';
import { changedElsewhere, err, ok } from '@/lib/result';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertEventType,
  insertPlayer,
  insertRequest,
  leaguePlayerId,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { hideInProgressBannerAction } from './in-progress-banner-actions';

import type { Database } from '@/lib/db';

// The session check, the log and the refresh of the screens that a save asks for are
// replaced. The save and the read of the database are the real ones, watched, so that a test
// sees whether the save ran, or has one of them answer for a case that a test database
// cannot play.
const { requireSession, revalidatePath, logger } = vi.hoisted(() => ({
  requireSession: vi.fn(),
  revalidatePath: vi.fn(),
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock(import('@/lib/auth'), () => ({ requireSession }));
vi.mock(import('@/lib/backtests'), async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, hideInProgressBanner: vi.fn(actual.hideInProgressBanner) };
});
vi.mock(import('@/lib/db'), async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, getDb: vi.fn(actual.getDb) };
});
vi.mock(import('@/lib/log'), () => ({ logger }));
vi.mock(import('next/cache'), async (importOriginal) => ({
  ...(await importOriginal()),
  revalidatePath,
}));

// Monday 23 November 2026, 10:00 in Paris, and a minute.
const NOW = toEpochMs(Date.UTC(2026, 10, 23, 9));
const MINUTE = 60_000;
// The instant that another save of the interface settings stored, an hour and a half ago.
const HIDDEN_ELSEWHERE_AT = toEpochMs(NOW - 90 * MINUTE);
const NOT_HIDDEN_NOW = 'The app cannot hide the banner right now: try again in a few minutes.';
const SESSION = { id: 4, device: 'Phone', openedAt: NOW, passwordStatus: 'chosen' } as const;

describe('hideInProgressBannerAction', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    vi.clearAllMocks();
    const database = await createTestDatabase();
    onTestFinished(database.close);
    onTestFinished(serveTestDatabase(database));
    db = database.db;
    requireSession.mockResolvedValue(ok(SESSION));
    await insertEventType(db);
    await insertPlayer(db, { source: 'p04' });
    const request = await insertRequest(db, { playerId: leaguePlayerId('p04') });
    // The copy of its prompt, 12 minutes ago.
    await db
      .update(backtestRequests)
      .set({ lastCopiedAt: new Date(NOW - 12 * MINUTE) })
      .where(eq(backtestRequests.id, request.id));
    onTestFinished(installFakeClock(fixedClock(NOW)));
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[IHM-40] [CL-IHM-13] hides the banner for every device, at the instant of "Later", and refreshes Home', async () => {
    await expect(inProgress(db)).resolves.not.toBeNull();

    const state = await hideInProgressBannerAction();

    expect(state).toStrictEqual({});
    await expect(inProgress(db)).resolves.toBeNull();
    await expect(getUiSetting(db, 'inProgressBannerHiddenAt')).resolves.toMatchObject({
      value: NOW,
    });
    expect(revalidatePath).toHaveBeenCalledExactlyOnceWith('/');
  });

  it.each([
    ['no session', { kind: 'log-in', redirect: '/log-in?next=%2F', ended: null }],
    ['a session of an initial password', { kind: 'choose-password', redirect: '/choose-password' }],
  ] as const)(
    '[IHM-40] [IHM-08] hides nothing for %s, and has the device load the login page again',
    async (_name, refusal) => {
      requireSession.mockResolvedValue(err(refusal));

      const state = await hideInProgressBannerAction();

      expect(state).toStrictEqual({ reloadAt: '/log-in?next=%2F' });
      await expect(inProgress(db)).resolves.not.toBeNull();
      await expect(getUiSetting(db, 'inProgressBannerHiddenAt')).resolves.toMatchObject({
        value: null,
      });
      expect(revalidatePath).not.toHaveBeenCalled();
    },
  );

  it('[IHM-40] says the banner could not be hidden, and logs why, when the session cannot be checked', async () => {
    requireSession.mockResolvedValue(err({ kind: 'database-not-configured' }));

    const state = await hideInProgressBannerAction();

    expect(state).toStrictEqual({ message: NOT_HIDDEN_NOW });
    expect(logger.error).toHaveBeenCalledExactlyOnceWith('The banner was not hidden.', {
      cause: 'database-not-configured',
    });
    expect(hideInProgressBanner).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it('[IHM-40] says the banner could not be hidden, and logs why, on a server without a database', async () => {
    // A preview with the fakes switch: the one valid Vercel configuration without a URL.
    vi.stubEnv('VERCEL_ENV', 'preview');
    vi.stubEnv('EGOSCOPE_FAKES', 'all');
    onTestFinished(() => {
      vi.unstubAllEnvs();
      vi.resetModules();
    });
    // The environment is read once, when it loads: the action is loaded afresh, with the
    // real database module, since the watched one above keeps the environment it was built on.
    vi.doUnmock(import('@/lib/db'));
    vi.resetModules();
    const fresh = await import('./in-progress-banner-actions');

    const state = await fresh.hideInProgressBannerAction();

    expect(state).toStrictEqual({ message: NOT_HIDDEN_NOW });
    expect(logger.error).toHaveBeenCalledExactlyOnceWith('The banner was not hidden.', {
      cause: 'database-not-configured',
    });
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  describe('when the interface settings changed meanwhile', () => {
    it('[CL-IHM-18] [IHM-40] gives the instant at which the banner now stands hidden, in the owner’s zone', async () => {
      vi.mocked(hideInProgressBanner).mockResolvedValueOnce(
        err(changedElsewhere({ value: HIDDEN_ELSEWHERE_AT, version: 3 })),
      );

      const state = await hideInProgressBannerAction();

      expect(state).toStrictEqual({ currentVersion: 'Hidden since Mon 23 Nov 2026, 08:30' });
      expect(revalidatePath).not.toHaveBeenCalled();
    });

    it('[CL-IHM-18] [IHM-40] writes the instant in the zone of display.timeZone', async () => {
      await db.transaction(async (tx) =>
        setParam(tx, { key: 'display.timeZone', value: 'America/New_York', expectedVersion: 0 }),
      );
      vi.mocked(hideInProgressBanner).mockResolvedValueOnce(
        err(changedElsewhere({ value: HIDDEN_ELSEWHERE_AT, version: 3 })),
      );

      const state = await hideInProgressBannerAction();

      expect(state).toStrictEqual({ currentVersion: 'Hidden since Mon 23 Nov 2026, 02:30' });
    });

    it('[CL-IHM-18] [IHM-40] says that the banner is not hidden when the other save left it shown', async () => {
      vi.mocked(hideInProgressBanner).mockResolvedValueOnce(
        err(changedElsewhere({ value: null, version: 3 })),
      );

      const state = await hideInProgressBannerAction();

      expect(state).toStrictEqual({ currentVersion: 'Not hidden' });
    });

    it('[CL-IHM-18] [IHM-40] says the banner could not be hidden when the setting cannot be read again', async () => {
      vi.mocked(hideInProgressBanner).mockResolvedValueOnce(
        err(changedElsewhere({ value: HIDDEN_ELSEWHERE_AT, version: 3 })),
      );
      vi.mocked(getDb).mockResolvedValueOnce({
        ok: false,
        error: { kind: 'database-not-configured' },
      });

      const state = await hideInProgressBannerAction();

      expect(state).toStrictEqual({ message: NOT_HIDDEN_NOW });
    });
  });
});
