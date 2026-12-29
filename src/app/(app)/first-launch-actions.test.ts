import assert from 'node:assert/strict';

import { refresh } from 'next/cache';
import { redirect } from 'next/navigation';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase, serveTestDatabase, uiState } from '@/lib/db';
import { guardScreen } from '@/lib/navigation';
import { getUiSetting, setUiSetting } from '@/lib/params';
import { DATABASE_TEST_TIMEOUT_MS } from '@/lib/testing';
import { toEpochMs } from '@/lib/time';

import { hideGuideAction } from './first-launch-actions';

import type { Database } from '@/lib/db';

// The guard and the refresh of the screen, the same functions in every copy of the modules
// that a test loads afresh.
const harness = vi.hoisted(() => ({ guardScreen: vi.fn(), refresh: vi.fn() }));

// The guard proves itself on a database of its own (screen-guard.test.ts): the action owns
// the path it passes, and that a redirect of the guard stops it.
vi.mock(import('@/lib/navigation'), async (importOriginal) => ({
  ...(await importOriginal()),
  guardScreen: harness.guardScreen,
}));

vi.mock(import('next/cache'), async (importOriginal) => ({
  ...(await importOriginal()),
  refresh: harness.refresh,
}));

const VIEWED_AT = toEpochMs(Date.UTC(2026, 10, 4, 9));
const NEVER_SAVED = 0;
// A version that no save of the interface settings has reached.
const UNREACHED_VERSION = 5;

/** The error that `redirect()` throws to the login page that returns to Home, which the guard's rejection carries. */
function redirection(): Error {
  try {
    redirect('/log-in?next=%2F');
  } catch (error) {
    assert.ok(error instanceof Error);
    return error;
  }
}

/** A database of the test's own, served as the process database, which `transaction()` opens. */
async function servedDatabase(): Promise<Database> {
  const database = await createTestDatabase();
  onTestFinished(database.close);
  onTestFinished(serveTestDatabase(database));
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

  it('[CL-IHM-18] [TRV-14] stores no row of the interface settings for a refused save', async () => {
    const db = await servedDatabase();

    const state = await hideGuideAction(UNREACHED_VERSION);

    expect(state).toStrictEqual({ changed: { hidden: false, version: NEVER_SAVED } });
    await expect(db.select().from(uiState)).resolves.toStrictEqual([]);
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

  it('says that the app cannot hide the guide when no database is configured', async () => {
    // A preview with the fakes switch: the one valid Vercel configuration without a database URL.
    vi.resetModules();
    vi.stubEnv('VERCEL_ENV', 'preview');
    vi.stubEnv('EGOSCOPE_FAKES', 'all');
    const fresh = await import('./first-launch-actions');
    const freshLog = await import('@/lib/log');
    const logged = vi.spyOn(freshLog.logger, 'error');

    expect(await fresh.hideGuideAction(NEVER_SAVED)).toStrictEqual({
      message: 'The app cannot hide the guide right now: try again in a few minutes.',
    });
    expect(logged).toHaveBeenCalledExactlyOnceWith(
      'The getting-started guide could not be hidden.',
      {
        cause: 'database-not-configured',
      },
    );
    expect(refresh).not.toHaveBeenCalled();
  });
});
