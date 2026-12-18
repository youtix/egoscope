import assert from 'node:assert/strict';

import { refresh } from 'next/cache';
import { redirect } from 'next/navigation';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase } from '@/lib/db';
import { guardScreen } from '@/lib/navigation';
import { getUiSetting, setUiSetting } from '@/lib/params';
import { DATABASE_TEST_TIMEOUT_MS } from '@/lib/testing';
import { toEpochMs } from '@/lib/time';

import { hideGuideAction } from './first-launch-actions';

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

vi.mock(import('next/cache'), async (importOriginal) => ({
  ...(await importOriginal()),
  refresh: vi.fn(),
}));

const VIEWED_AT = toEpochMs(Date.UTC(2026, 10, 4, 9));
const NEVER_SAVED = 0;

/** The error that `redirect()` throws to the login page that returns to Home, which the guard's rejection carries. */
function redirection(): Error {
  try {
    redirect('/log-in?next=%2F');
  } catch (error) {
    assert.ok(error instanceof Error);
    return error;
  }
}

/** A database of the test's own, which the action reaches through `getDb()`. */
async function servedDatabase(): Promise<Database> {
  const database = await createTestDatabase();
  onTestFinished(database.close);
  harness.getDb.mockResolvedValue({ ok: true, db: database.db });
  return database.db;
}

describe('hideGuideAction', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  beforeEach(() => {
    vi.mocked(guardScreen).mockReset();
    vi.mocked(refresh).mockReset();
  });

  it('[IHM-53] stores the guide as hidden for every device, with the version the screen showed, and refreshes the screen', async () => {
    const db = await servedDatabase();

    const state = await hideGuideAction(NEVER_SAVED);

    expect(state).toStrictEqual({});
    expect(await getUiSetting(db, 'onboardingGuideHidden')).toStrictEqual({
      value: true,
      version: 1,
    });
    expect(guardScreen).toHaveBeenCalledExactlyOnceWith('/');
    expect(refresh).toHaveBeenCalledOnce();
  });

  it('[CL-IHM-18] refuses a save sent with a stale version, keeps the guide and gives the setting as it now stands', async () => {
    const db = await servedDatabase();
    await db.transaction(async (tx) =>
      setUiSetting(tx, {
        key: 'firstProfileViewedAt',
        value: VIEWED_AT,
        expectedVersion: NEVER_SAVED,
      }),
    );

    const state = await hideGuideAction(NEVER_SAVED);

    expect(state).toStrictEqual({ changed: { hidden: false, version: 1 } });
    expect(await getUiSetting(db, 'onboardingGuideHidden')).toStrictEqual({
      value: false,
      version: 1,
    });
    expect(refresh).not.toHaveBeenCalled();
  });

  it('[CL-IHM-18] hides the guide with the version that a refusal gave', async () => {
    const db = await servedDatabase();
    await db.transaction(async (tx) =>
      setUiSetting(tx, {
        key: 'firstProfileViewedAt',
        value: VIEWED_AT,
        expectedVersion: NEVER_SAVED,
      }),
    );
    const refused = await hideGuideAction(NEVER_SAVED);
    const refusedVersion = refused.changed?.version ?? NEVER_SAVED;

    const state = await hideGuideAction(refusedVersion);

    expect(state).toStrictEqual({});
    expect(await getUiSetting(db, 'onboardingGuideHidden')).toStrictEqual({
      value: true,
      version: 2,
    });
  });

  it('[CL-IHM-18] says that the guide is already hidden when another device hid it meanwhile', async () => {
    const db = await servedDatabase();
    await db.transaction(async (tx) =>
      setUiSetting(tx, {
        key: 'onboardingGuideHidden',
        value: true,
        expectedVersion: NEVER_SAVED,
      }),
    );

    expect(await hideGuideAction(NEVER_SAVED)).toStrictEqual({
      changed: { hidden: true, version: 1 },
    });
  });

  it('[IHM-10] sends a device without a session to the login page and stores nothing', async () => {
    const db = await servedDatabase();
    // The real guard redirects from an async function: its answer is a rejection.
    vi.mocked(guardScreen).mockRejectedValue(redirection());

    await expect(hideGuideAction(NEVER_SAVED)).rejects.toMatchObject({
      digest: 'NEXT_REDIRECT;replace;/log-in?next=%2F;307;',
    });

    expect(await getUiSetting(db, 'onboardingGuideHidden')).toStrictEqual({
      value: false,
      version: NEVER_SAVED,
    });
    expect(refresh).not.toHaveBeenCalled();
  });

  it('[IHM-53] says that the app cannot hide the guide when no database is configured', async () => {
    harness.getDb.mockResolvedValue({ ok: false, error: { kind: 'database-not-configured' } });

    expect(await hideGuideAction(NEVER_SAVED)).toStrictEqual({
      message: 'The app cannot hide the guide right now: try again in a few minutes.',
    });
    expect(refresh).not.toHaveBeenCalled();
  });
});
