import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { requireSession } from '@/lib/auth';
import { createTestDatabase } from '@/lib/db';
import { getUiSetting, setUiSetting } from '@/lib/params';
import { DATABASE_TEST_TIMEOUT_MS } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { recordFirstProfileView } from './first-view-actions';

import type { Database } from '@/lib/db';

const { getDb } = vi.hoisted(() => ({ getDb: vi.fn() }));
vi.mock(import('@/lib/db'), async (importOriginal) => ({ ...(await importOriginal()), getDb }));
vi.mock(import('@/lib/auth'), () => ({ requireSession: vi.fn() }));
// The reads of the settings run as they are, unless a test gives their answer.
// @ts-expect-error -- a mock of the generic read of a setting loses its type parameter.
vi.mock(import('@/lib/params'), async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, getUiSetting: vi.fn(actual.getUiSetting) };
});

// The display of the profile, Monday 23 November 2026 at 10:00 in Paris; an earlier
// first view, Saturday 21 November 2026 at 18:00 in Paris.
const SHOWN_AT = toEpochMs(Date.UTC(2026, 10, 23, 9));
const EARLIER_AT = toEpochMs(Date.UTC(2026, 10, 21, 17));

/** A signed-in device, a database of its own that the action reaches, and the clock at `SHOWN_AT`. */
async function signedIn(): Promise<Database> {
  const database = await createTestDatabase();
  onTestFinished(database.close);
  onTestFinished(installFakeClock(fixedClock(SHOWN_AT)));
  vi.mocked(requireSession).mockResolvedValue({
    ok: true,
    value: { id: 4, device: 'Phone', openedAt: EARLIER_AT, passwordStatus: 'chosen' },
  });
  getDb.mockResolvedValue({ ok: true, db: database.db });
  return database.db;
}

/** The recorded instant of the first profile viewed. */
async function recorded(db: Database): Promise<number | null> {
  const { value } = await getUiSetting(db, 'firstProfileViewedAt');
  return value;
}

describe('recordFirstProfileView', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[IHM-53] [CL-IHM-13] records the display of the first profile at the instant it shows', async () => {
    const db = await signedIn();

    await expect(recordFirstProfileView()).resolves.toBe('recorded');
    expect(await recorded(db)).toBe(SHOWN_AT);
    expect(requireSession).toHaveBeenCalledExactlyOnceWith('/');
  });

  it('[IHM-53] [CL-IHM-13] never moves the instant of a first profile recorded before', async () => {
    const db = await signedIn();
    const { version } = await getUiSetting(db, 'firstProfileViewedAt');
    await db.transaction(async (tx) =>
      setUiSetting(tx, {
        key: 'firstProfileViewedAt',
        value: EARLIER_AT,
        expectedVersion: version,
      }),
    );

    await expect(recordFirstProfileView()).resolves.toBe('already_recorded');
    expect(await recorded(db)).toBe(EARLIER_AT);
  });

  it('[IHM-53] [CL-IHM-18] keeps the instant that another device recorded between the read and the write', async () => {
    const db = await signedIn();
    const unread = await getUiSetting(db, 'firstProfileViewedAt');
    await db.transaction(async (tx) =>
      setUiSetting(tx, {
        key: 'firstProfileViewedAt',
        value: EARLIER_AT,
        expectedVersion: unread.version,
      }),
    );
    // The action read the setting before the other device's record.
    vi.mocked(getUiSetting).mockResolvedValueOnce(unread);

    await expect(recordFirstProfileView()).resolves.toBe('already_recorded');
    expect(await recorded(db)).toBe(EARLIER_AT);
  });

  it('[IHM-53] [TRV-58] writes nothing for a device without a session, before any read', async () => {
    vi.mocked(requireSession).mockResolvedValue({
      ok: false,
      error: { kind: 'log-in', redirect: '/log-in?next=%2F', ended: 'expired' },
    });

    await expect(recordFirstProfileView()).resolves.toBe('no_session');
    expect(getDb).not.toHaveBeenCalled();
  });

  it('[IHM-53] writes nothing on a server that cannot reach its database', async () => {
    vi.mocked(requireSession).mockResolvedValue({
      ok: true,
      value: { id: 4, device: 'Phone', openedAt: EARLIER_AT, passwordStatus: 'chosen' },
    });
    getDb.mockResolvedValue({ ok: false, error: { kind: 'database-not-configured' } });

    await expect(recordFirstProfileView()).resolves.toBe('unavailable');
  });
});
