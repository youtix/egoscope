import assert from 'node:assert/strict';

import { refresh } from 'next/cache';
import { redirect } from 'next/navigation';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase } from '@/lib/db';
import { logger } from '@/lib/log';
import { guardScreen } from '@/lib/navigation';
import { getUiSetting, setUiSetting } from '@/lib/params';
import { DATABASE_TEST_TIMEOUT_MS } from '@/lib/testing';
import { toEpochMs } from '@/lib/time';

import { reopenGuideAction } from './actions';

import type { Database, DatabaseResult } from '@/lib/db';

// The database behind `getDb()`: each test serves one of its own.
const harness = vi.hoisted(() => ({ getDb: vi.fn<() => Promise<DatabaseResult>>() }));

vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDb: harness.getDb,
}));

// The guard proves itself on a database of its own (screen-guard.test.ts): the action owns
// the path it passes, and that a redirect of the guard stops it.
vi.mock(import('@/lib/navigation'), async (importOriginal) => ({
  ...(await importOriginal()),
  guardScreen: vi.fn(),
}));

vi.mock(import('@/lib/log'), async (importOriginal) => {
  const original = await importOriginal();
  return { ...original, logger: { ...original.logger, error: vi.fn() } };
});

vi.mock(import('next/cache'), async (importOriginal) => ({
  ...(await importOriginal()),
  refresh: vi.fn(),
}));

const VIEWED_AT = toEpochMs(Date.UTC(2026, 10, 4, 9));
const NEVER_SAVED = 0;

/** The error that `redirect()` throws to the login page that returns to Help, which the guard's rejection carries. */
function redirection(): Error {
  try {
    redirect('/log-in?next=%2Fhelp');
  } catch (error) {
    assert.ok(error instanceof Error);
    return error;
  }
}

/** A database of the test's own, which the action reaches through `getDb()`, its guide hidden at version 1. */
async function servedDatabaseWithHiddenGuide(): Promise<Database> {
  const database = await createTestDatabase();
  onTestFinished(database.close);
  harness.getDb.mockResolvedValue({ ok: true, db: database.db });
  await database.db.transaction(async (tx) =>
    setUiSetting(tx, { key: 'onboardingGuideHidden', value: true, expectedVersion: NEVER_SAVED }),
  );
  return database.db;
}

describe('reopenGuideAction', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  beforeEach(() => {
    vi.mocked(guardScreen).mockReset();
    vi.mocked(refresh).mockReset();
    vi.mocked(logger.error).mockReset();
  });

  it('[IHM-53] stores the guide as shown for every device, with the version the screen showed, and refreshes the screen', async () => {
    const db = await servedDatabaseWithHiddenGuide();

    const state = await reopenGuideAction(1);

    expect(state).toStrictEqual({ reopened: { version: 2 } });
    expect(await getUiSetting(db, 'onboardingGuideHidden')).toStrictEqual({
      value: false,
      version: 2,
    });
    expect(refresh).toHaveBeenCalledOnce();
  });

  it('[IHM-10] checks the session of the Help screen before it reads or stores anything', async () => {
    await servedDatabaseWithHiddenGuide();

    await reopenGuideAction(1);

    expect(guardScreen).toHaveBeenCalledExactlyOnceWith('/help');
  });

  it('[CL-IHM-18] refuses a save sent with a stale version, keeps the guide hidden and gives the setting as it now stands', async () => {
    const db = await servedDatabaseWithHiddenGuide();

    const state = await reopenGuideAction(NEVER_SAVED);

    expect(state).toStrictEqual({ changed: { hidden: true, version: 1 } });
    expect(await getUiSetting(db, 'onboardingGuideHidden')).toStrictEqual({
      value: true,
      version: 1,
    });
    expect(refresh).not.toHaveBeenCalled();
  });

  it('[CL-IHM-18] refuses a stale save after another setting of the interface moved the version', async () => {
    const db = await servedDatabaseWithHiddenGuide();
    await db.transaction(async (tx) =>
      setUiSetting(tx, { key: 'firstProfileViewedAt', value: VIEWED_AT, expectedVersion: 1 }),
    );

    expect(await reopenGuideAction(1)).toStrictEqual({ changed: { hidden: true, version: 2 } });
  });

  it('[CL-IHM-18] reopens the guide with the version that a refusal gave', async () => {
    const db = await servedDatabaseWithHiddenGuide();
    const refused = await reopenGuideAction(NEVER_SAVED);
    const refusedVersion = refused.changed?.version ?? NEVER_SAVED;

    const state = await reopenGuideAction(refusedVersion);

    expect(state).toStrictEqual({ reopened: { version: 2 } });
    expect(await getUiSetting(db, 'onboardingGuideHidden')).toStrictEqual({
      value: false,
      version: 2,
    });
  });

  it('[IHM-10] sends a device without a session to the login page and stores nothing', async () => {
    const db = await servedDatabaseWithHiddenGuide();
    // The real guard redirects from an async function: its answer is a rejection.
    vi.mocked(guardScreen).mockRejectedValue(redirection());

    await expect(reopenGuideAction(1)).rejects.toMatchObject({
      digest: 'NEXT_REDIRECT;replace;/log-in?next=%2Fhelp;307;',
    });

    expect(await getUiSetting(db, 'onboardingGuideHidden')).toStrictEqual({
      value: true,
      version: 1,
    });
    expect(refresh).not.toHaveBeenCalled();
  });

  it('[IHM-53] says that the app cannot reopen the guide when no database is configured', async () => {
    harness.getDb.mockResolvedValue({ ok: false, error: { kind: 'database-not-configured' } });

    expect(await reopenGuideAction(NEVER_SAVED)).toStrictEqual({
      message: 'The app cannot reopen the guide right now: try again in a few minutes.',
    });
    expect(refresh).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledExactlyOnceWith(
      'The getting-started guide could not be reopened.',
      { cause: 'database-not-configured' },
    );
  });
});
