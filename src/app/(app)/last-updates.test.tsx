import { render, screen } from '@testing-library/react';
import axe from 'axe-core';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase, taskRuns } from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertCollectionRun,
  insertDetectionRun,
  setOwnerParam,
} from '@/lib/testing';

import { LastUpdates } from './last-updates';

import type { Database, getDb } from '@/lib/db';

const harness = vi.hoisted(() => ({ getDb: vi.fn<typeof getDb>() }));
vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDb: harness.getDb,
}));
// The router proves itself in refresh-button.test.tsx: here the button is only shown.
vi.mock(import('./refresh-button'), () => ({
  RefreshButton: () => <p>The refresh button</p>,
}));

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const PASS_ID = '6f1c2f0e-3b7a-4c59-9d8e-2a4b6c8d0e1f';
// The run of the update of 24 November 2026: due at 14:00 UTC, ended at 16:00, with the data
// of the source's refresh of 13:05.
const REFRESHED_AT = new Date(Date.UTC(2026, 10, 24, 13, 5));
const STARTED_AT = new Date(Date.UTC(2026, 10, 24, 14));
const FINISHED_AT = new Date(Date.UTC(2026, 10, 24, 16));

describe('LastUpdates', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    const database = await createTestDatabase();
    onTestFinished(database.close);
    db = database.db;
    harness.getDb.mockResolvedValue({ ok: true, db });
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[IHM-19] says that the statistics were never updated before any update, with the refresh button', async () => {
    const { container } = render(await LastUpdates());

    expect(screen.getByRole('term')).toHaveTextContent(/^Last statistics update$/u);
    expect(screen.getByRole('definition')).toHaveTextContent(/^Never$/u);
    expect(screen.getByText('The refresh button')).toBeVisible();
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[IHM-19] [CL-IHM-04] [CL-TRV-23] dates the last update by the source’s refresh that it fetched, in the short form and in the zone of the owner', async () => {
    await db.insert(taskRuns).values({
      taskKey: 'statistics-update',
      passId: PASS_ID,
      trigger: 'scheduled',
      dueAt: STARTED_AT,
      startedAt: STARTED_AT,
      finishedAt: FINISHED_AT,
      result: 'succeeded',
      lastRefreshSeenAt: REFRESHED_AT,
    });

    const view = render(await LastUpdates());

    expect(screen.getByRole('definition')).toHaveTextContent(
      /^Source data of Tue 24 Nov 2026, 14:05$/u,
    );

    view.unmount();
    await setOwnerParam(db, 'display.timeZone', 'America/New_York');
    render(await LastUpdates());

    expect(screen.getByRole('definition')).toHaveTextContent(
      /^Source data of Tue 24 Nov 2026, 08:05$/u,
    );
  });

  it('[IHM-19] gives the last detection after the last statistics update on a Lot 2 server', async () => {
    const run = await insertCollectionRun(db, {
      overrides: { taskKey: 'detection', startedAt: STARTED_AT },
    });
    await insertDetectionRun(db, { taskRunId: run.id });
    vi.stubEnv('EGOSCOPE_LOT', '2');
    vi.resetModules();
    const { LastUpdates: Lot2Updates } = await import('./last-updates');

    render(await Lot2Updates());

    expect(screen.getAllByRole('term').map((term) => term.textContent)).toStrictEqual([
      'Last statistics update',
      'Last detection',
    ]);
    expect(screen.getAllByRole('definition').map((fact) => fact.textContent)).toStrictEqual([
      'Never',
      'Tue 24 Nov 2026, 15:00',
    ]);
  });

  it('[IHM-19] leaves a server without a database to the error screen', async () => {
    harness.getDb.mockResolvedValue({ ok: false, error: { kind: 'database-not-configured' } });

    await expect(LastUpdates()).rejects.toThrow(
      'The server cannot read the last updates: database-not-configured.',
    );
  });
});
