import { render, screen } from '@testing-library/react';
import axe from 'axe-core';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase, incidents } from '@/lib/db';
import { DATABASE_TEST_TIMEOUT_MS, setOwnerParam } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { IncidentsSection } from './incidents-section';

import type { Database, DatabaseResult } from '@/lib/db';

const harness = vi.hoisted(() => ({ getDb: vi.fn<() => Promise<DatabaseResult>>() }));
vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDb: harness.getDb,
}));

const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };

/** An instant of 25 November 2026 in UTC, an hour behind Paris. */
const at = (hour: number, minute = 0): Date => new Date(Date.UTC(2026, 10, 25, hour, minute));
const NOW = toEpochMs(at(10).getTime());

/** The whole text of each incident that the section lists, in order. */
const lines = (): readonly (string | null)[] =>
  screen.queryAllByRole('listitem').map((line) => line.textContent);

describe('IncidentsSection', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(NOW)));
    const database = await createTestDatabase();
    onTestFinished(database.close);
    db = database.db;
    harness.getDb.mockResolvedValue({ ok: true, db });
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[TRV-45] [TRV-46] lists the open incidents from the oldest, two of one kind apart, with their names and their starts, and leaves the closed ones out', async () => {
    await db.insert(incidents).values([
      { kind: 'task_not_run', causeKey: 'purge', openedAt: at(9) },
      { kind: 'quota_warning', causeKey: 'database', serviceRole: 'database', openedAt: at(8) },
      { kind: 'task_not_run', causeKey: 'link-check', openedAt: at(7) },
      { kind: 'logins_refused', status: 'closed', openedAt: at(5), closedAt: at(6) },
    ]);

    const { container } = render(await IncidentsSection());

    expect(screen.getByRole('heading', { level: 2, name: 'Open incidents' })).toBeVisible();
    expect(lines()).toStrictEqual([
      'Task not runSince Wed 25 Nov 2026, 08:00',
      'Quota warning — DatabaseSince Wed 25 Nov 2026, 09:00',
      'Task not runSince Wed 25 Nov 2026, 10:00',
    ]);
    expect(screen.queryByText(/^Hidden/u)).not.toBeInTheDocument();
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[TRV-45] [CL-TRV-11] marks and counts the incidents that the owner hid, says that an incident closes by itself, and offers nothing that closes or hides one', async () => {
    await db.insert(incidents).values([
      { kind: 'backup_failed', causeKey: 'storage', openedAt: at(7), hiddenAt: at(9) },
      { kind: 'logins_refused', openedAt: at(8) },
      { kind: 'export_reminder', openedAt: at(9), hiddenAt: at(9, 30) },
    ]);

    const { container } = render(await IncidentsSection());

    expect(lines()).toStrictEqual([
      'Backup failedSince Wed 25 Nov 2026, 08:00Hidden on Home',
      'Logins refusedSince Wed 25 Nov 2026, 09:00',
      'Export reminderSince Wed 25 Nov 2026, 10:00Hidden on Home',
    ]);
    expect(screen.getByText('Hidden incidents: 2')).toBeVisible();
    expect(screen.getByText('An incident closes by itself once its cause is gone.')).toBeVisible();
    expect([...screen.queryAllByRole('button'), ...screen.queryAllByRole('link')]).toStrictEqual(
      [],
    );
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[TRV-64] shows nothing of an incident but its name and its start: neither its internal key nor what else it stores', async () => {
    await db.insert(incidents).values({
      kind: 'quota_reached',
      causeKey: 'dummy-internal-key',
      serviceRole: 'stats_source',
      quotaCauses: ['not_answering'],
      details: { waitingArticles: 210 },
      openedAt: at(8),
    });

    const { container } = render(await IncidentsSection());

    expect(lines()).toStrictEqual(['Quota reached — Stats sourceSince Wed 25 Nov 2026, 09:00']);
    // No attribute holds the key either.
    expect(container).not.toContainHTML('dummy-internal-key');
  });

  it('[TRV-46] [CL-TRV-02] writes the start of an incident in the zone that the owner set', async () => {
    await setOwnerParam(db, 'display.timeZone', 'America/New_York');
    await db.insert(incidents).values({ kind: 'logins_refused', openedAt: at(3) });

    render(await IncidentsSection());

    expect(lines()).toStrictEqual(['Logins refusedSince Tue 24 Nov 2026, 22:00']);
  });

  it('[TRV-45] [IHM-56] says that no incident is open, and why, without a list', async () => {
    const { container } = render(await IncidentsSection());

    expect(screen.getByRole('heading', { level: 3, name: 'No open incident' })).toBeVisible();
    expect(
      screen.getByText(
        'The app opens an incident by itself when it meets a problem, such as a failed backup: you have nothing to do.',
      ),
    ).toBeVisible();
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });
});
