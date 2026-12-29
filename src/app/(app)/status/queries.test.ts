import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase, incidents } from '@/lib/db';
import { DATABASE_TEST_TIMEOUT_MS, setOwnerParam } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import type { Database, DatabaseResult } from '@/lib/db';

const harness = vi.hoisted(() => ({
  getDb: vi.fn<() => Promise<DatabaseResult>>(),
  io: vi.fn<() => Promise<void>>(),
}));
vi.mock(import('next/cache'), async (importOriginal) => ({
  ...(await importOriginal()),
  io: harness.io,
}));
vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDb: harness.getDb,
}));

// Wednesday 25 November 2026, 10:00 UTC.
const AT = toEpochMs(Date.UTC(2026, 10, 25, 10));
const MINUTE_MS = 60_000;

/** The reads, loaded afresh over the process's fake runtime cache, which holds the tick records. */
async function load() {
  vi.resetModules();
  vi.stubEnv('EGOSCOPE_FAKES', 'runtime-cache');
  vi.stubGlobal(Symbol.for('egoscope.runtime-cache.process-fake'), undefined);
  return { ...(await import('./queries')), ...(await import('@/lib/wake-plan')) };
}

describe('the shared reads of the status screen', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(AT)));
    const database = await createTestDatabase();
    onTestFinished(database.close);
    db = database.db;
    harness.getDb.mockResolvedValue({ ok: true, db });
    harness.io.mockResolvedValue();
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[CL-TRV-02] [TRV-46] gives the database, the zone and the parameters that the owner set, and the instant of the clock', async () => {
    await setOwnerParam(db, 'display.timeZone', 'America/New_York');
    await setOwnerParam(db, 'scheduler.expectedTickIntervalMinutes', 10);
    const { statusContext } = await load();

    const context = await statusContext();

    expect(context.db).toBe(db);
    expect(context.zone).toBe('America/New_York');
    expect(context.params.get('scheduler.expectedTickIntervalMinutes')).toBe(10);
    expect(context.at).toBe(AT);
  });

  it('[TRV-46] reads nothing before the request comes, which a prerender never sees', async () => {
    harness.io.mockRejectedValue(new Error('This is a prerender.'));
    const { statusContext } = await load();

    await expect(statusContext()).rejects.toThrow('This is a prerender.');

    expect(harness.getDb).not.toHaveBeenCalled();
  });

  it('[TRV-46] fails, for the error screen to show, on a server without a database', async () => {
    harness.getDb.mockResolvedValue({ ok: false, error: { kind: 'database-not-configured' } });
    const { statusContext } = await load();

    await expect(statusContext()).rejects.toThrow(
      'The server cannot read the app status: database-not-configured.',
    );
  });

  it('[TRV-32] judges the trigger at that instant by the interval that the owner set', async () => {
    const { recordTick, triggerReading } = await load();
    await recordTick('external-trigger', toEpochMs(AT - 15 * MINUTE_MS));

    // Fifteen minutes: more than twice the default five, less than twice ten.
    expect(await triggerReading()).toMatchObject({ trigger: 'degraded' });
    await setOwnerParam(db, 'scheduler.expectedTickIntervalMinutes', 10);

    expect(await triggerReading()).toStrictEqual({
      trigger: 'normal',
      lastAcceptedAt: AT - 15 * MINUTE_MS,
      callers: [{ caller: 'external-trigger', lastCallAt: AT - 15 * MINUTE_MS }],
      runtimeCache: 'normal',
    });
  });

  it.each([
    ['1', 'without the kinds that only Lot 2 opens', ['export_reminder', 'backup_failed']],
    ['2', 'of every kind', ['export_reminder', 'telegram_link_broken', 'backup_failed']],
  ])(
    '[TRV-45] [TRV-46] gives the open incidents of Lot %s, %s, oldest first, a hidden one included',
    async (lot, _which, kinds) => {
      vi.stubEnv('EGOSCOPE_LOT', lot);
      const hoursBefore = (hours: number): Date => new Date(AT - hours * 60 * MINUTE_MS);
      await db.insert(incidents).values([
        { kind: 'backup_failed', causeKey: 'storage', openedAt: hoursBefore(1) },
        { kind: 'telegram_link_broken', openedAt: hoursBefore(2) },
        { kind: 'export_reminder', openedAt: hoursBefore(3), hiddenAt: hoursBefore(1) },
        {
          kind: 'logins_refused',
          status: 'closed',
          openedAt: hoursBefore(5),
          closedAt: hoursBefore(4),
        },
      ]);
      const { openIncidents } = await load();

      const open = await openIncidents();

      expect(open.map(({ kind }) => kind)).toStrictEqual(kinds);
      expect(open[0]?.hiddenAt).toBe(AT - 60 * MINUTE_MS);
    },
  );
});
