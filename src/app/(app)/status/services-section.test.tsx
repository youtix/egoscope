import { render, screen } from '@testing-library/react';
import axe from 'axe-core';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase, incidents } from '@/lib/db';
import { DATABASE_TEST_TIMEOUT_MS } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import type { Database, DatabaseResult } from '@/lib/db';

const harness = vi.hoisted(() => ({ getDb: vi.fn<() => Promise<DatabaseResult>>() }));
vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDb: harness.getDb,
}));

const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
// Wednesday 25 November 2026, 10:00 UTC.
const AT = toEpochMs(Date.UTC(2026, 10, 25, 10));
const MINUTE_MS = 60_000;
const EARLIER = new Date(AT - 60 * MINUTE_MS);
const LAST_CALL = toEpochMs(AT - MINUTE_MS);

/** The section of `lot`, loaded afresh over the process's fake runtime cache, and what fills that cache. */
async function load(lot: '1' | '2' = '1') {
  vi.resetModules();
  vi.stubEnv('EGOSCOPE_FAKES', 'runtime-cache');
  vi.stubEnv('EGOSCOPE_LOT', lot);
  vi.stubGlobal(Symbol.for('egoscope.runtime-cache.process-fake'), undefined);
  const { processFakeRuntimeCache } = await import('@/lib/runtime-cache');
  return {
    cache: processFakeRuntimeCache(),
    ...(await import('@/lib/wake-plan')),
    ...(await import('./services-section')),
  };
}

/** The whole text of each line of the section, in order: the service, then its status. */
const lines = (): readonly (string | null)[] =>
  screen.getAllByRole('listitem').map((line) => line.textContent);

describe('ServicesSection', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(AT)));
    const database = await createTestDatabase();
    onTestFinished(database.close);
    db = database.db;
    harness.getDb.mockResolvedValue({ ok: true, db });
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[TRV-46] [CL-TRV-33] lists the services that Lot 1 uses, all normal without an incident, and none that only Lot 2 uses', async () => {
    const { recordTick, ServicesSection } = await load();
    await recordTick('external-trigger', LAST_CALL);

    const { container } = render(await ServicesSection());

    expect(screen.getByRole('heading', { level: 2, name: 'Services' })).toBeVisible();
    expect(lines()).toStrictEqual([
      'HostingNormal',
      'DatabaseNormal',
      'Stats sourceNormal',
      'Task triggerNormal',
      'Backup storageNormal',
    ]);
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[TRV-46] [CL-TRV-33] lists the eight services in Lot 2, with what its incidents say of them', async () => {
    const { recordTick, ServicesSection } = await load('2');
    await recordTick('external-trigger', LAST_CALL);
    await db.insert(incidents).values({ kind: 'telegram_link_broken', openedAt: EARLIER });

    render(await ServicesSection());

    expect(lines()).toStrictEqual([
      'HostingNormal',
      'DatabaseNormal',
      'Stats sourceNormal',
      'Language modelNormal',
      'News feedsNormal',
      'NotificationsUnavailable',
      'Task triggerNormal',
      'Backup storageNormal',
    ]);
  });

  it('[TRV-46] [TRV-45] gives a service the status of its open incidents, one that the owner hid included, and not that of a closed one', async () => {
    const { recordTick, ServicesSection } = await load();
    await recordTick('external-trigger', LAST_CALL);
    await db.insert(incidents).values([
      { kind: 'database_volume_warning', openedAt: EARLIER },
      { kind: 'backup_failed', causeKey: 'storage', openedAt: EARLIER, hiddenAt: new Date(AT) },
      {
        kind: 'stats_source_unavailable',
        causeKey: 'not_answering',
        status: 'closed',
        openedAt: EARLIER,
        closedAt: new Date(AT),
      },
    ]);

    const { container } = render(await ServicesSection());

    expect(lines()).toStrictEqual([
      'HostingNormal',
      'DatabaseDegraded',
      'Stats sourceNormal',
      'Task triggerNormal',
      'Backup storageUnavailable',
    ]);
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[TRV-46] gives the task trigger its own status, degraded without any incident once its calls stop', async () => {
    const { ServicesSection } = await load();

    render(await ServicesSection());

    expect(lines()).toStrictEqual([
      'HostingNormal',
      'DatabaseNormal',
      'Stats sourceNormal',
      'Task triggerDegraded',
      'Backup storageNormal',
    ]);
  });

  it('[TRV-46] shows the task trigger as unknown while the runtime cache fails', async () => {
    const { cache, recordTick, ServicesSection } = await load();
    await recordTick('external-trigger', LAST_CALL);
    cache.setAvailable(false);

    render(await ServicesSection());

    expect(lines()).toContain('Task triggerUnknown');
  });
});
