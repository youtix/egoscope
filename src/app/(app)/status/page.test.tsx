import { render, screen } from '@testing-library/react';
import { redirect } from 'next/navigation';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase } from '@/lib/db';
import { registry } from '@/lib/tasks';
import { DATABASE_TEST_TIMEOUT_MS, setOwnerParam } from '@/lib/testing';
import { toEpochMs } from '@/lib/time';

import { RestoreSection } from './backups-restore-section';
import { BackupsSection } from './backups-section';
import { ClassificationSection } from './classification-section';
import { ExportsSection } from './exports-section';
import { IncidentsSection } from './incidents-section';
import { startInstallationCheck } from './installation-check-actions';
import { InstallationCheckSection } from './installation-check-section';
import AppStatusPage from './page';
import { PendingSection } from './pending-section';
import { QuotasSection } from './quotas-section';
import { RefetchSection } from './refetch-section';
import { ServicesSection } from './services-section';
import { StorageSection } from './storage-section';
import { runTaskNow } from './task-run-actions';
import { RunTaskSection } from './task-run-section';
import { TasksSection } from './tasks-section';
import { TriggerSection } from './trigger-section';

import type { DatabaseResult } from '@/lib/db';
import type { guardScreen } from '@/lib/navigation';

// The guard proves itself on a database of its own (screen-guard.test.ts): the page owns the
// path it passes, that it calls the guard first, and that a refusal of the guard stops it.
const harness = vi.hoisted(() => ({
  getDb: vi.fn<() => Promise<DatabaseResult>>(),
  guardScreen: vi.fn<typeof guardScreen>(),
}));
vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDb: harness.getDb,
}));
vi.mock(import('@/lib/navigation'), async (importOriginal) => ({
  ...(await importOriginal()),
  guardScreen: harness.guardScreen,
}));
// Each section proves itself in its own test: the page owns their order and their props.
vi.mock(import('./tasks-section'), () => ({ TasksSection: vi.fn<typeof TasksSection>() }));
vi.mock(import('./task-run-section'), () => ({ RunTaskSection: vi.fn<typeof RunTaskSection>() }));
vi.mock(import('./trigger-section'), () => ({ TriggerSection: vi.fn<typeof TriggerSection>() }));
vi.mock(import('./refetch-section'), () => ({ RefetchSection: vi.fn<typeof RefetchSection>() }));
vi.mock(import('./services-section'), () => ({ ServicesSection: vi.fn<typeof ServicesSection>() }));
vi.mock(import('./incidents-section'), () => ({
  IncidentsSection: vi.fn<typeof IncidentsSection>(),
}));
vi.mock(import('./pending-section'), () => ({ PendingSection: vi.fn<typeof PendingSection>() }));
vi.mock(import('./classification-section'), () => ({
  ClassificationSection: vi.fn<typeof ClassificationSection>(),
}));
vi.mock(import('./installation-check-section'), () => ({
  InstallationCheckSection: vi.fn<typeof InstallationCheckSection>(),
}));
vi.mock(import('./quotas-section'), () => ({ QuotasSection: vi.fn<typeof QuotasSection>() }));
vi.mock(import('./storage-section'), () => ({ StorageSection: vi.fn<typeof StorageSection>() }));
vi.mock(import('./backups-section'), () => ({ BackupsSection: vi.fn<typeof BackupsSection>() }));
vi.mock(import('./exports-section'), () => ({ ExportsSection: vi.fn<typeof ExportsSection>() }));
vi.mock(import('./backups-restore-section'), () => ({
  RestoreSection: vi.fn<typeof RestoreSection>(),
}));

// The sections of the page, in its order.
const SECTIONS = [
  TasksSection,
  TriggerSection,
  ServicesSection,
  IncidentsSection,
  PendingSection,
  ClassificationSection,
  InstallationCheckSection,
  QuotasSection,
  StorageSection,
  BackupsSection,
  ExportsSection,
  RestoreSection,
];

describe('AppStatusPage', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  beforeEach(async () => {
    harness.guardScreen.mockResolvedValue({
      id: 4,
      device: 'Phone',
      openedAt: toEpochMs(Date.UTC(2026, 10, 25, 9)),
      passwordStatus: 'chosen',
    });
    const database = await createTestDatabase();
    onTestFinished(database.close);
    await setOwnerParam(database.db, 'display.timeZone', 'America/New_York');
    harness.getDb.mockResolvedValue({ ok: true, db: database.db });
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[TRV-46] [CL-TRV-02] guards its address, then names the owner’s zone', async () => {
    render(await AppStatusPage());

    expect(harness.guardScreen).toHaveBeenCalledExactlyOnceWith('/status');
    expect(screen.getByRole('heading', { level: 1, name: 'App status' })).toBeVisible();
    expect(screen.getByText('Times in New York time')).toBeVisible();
  });

  it('[TRV-46] [TRV-26] shows the scheduled tasks of the registry of the app, then every other section in the order of the page', async () => {
    render(await AppStatusPage());

    const orders = SECTIONS.map((section) => vi.mocked(section).mock.invocationCallOrder[0] ?? 0);
    expect(orders.every((order) => order > 0)).toBe(true);
    expect(orders).toStrictEqual(orders.toSorted((left, right) => left - right));
    const listed = vi.mocked(TasksSection).mock.calls[0]?.[0].registry.map(({ key }) => key);
    expect(listed).toStrictEqual(registry().map(({ key }) => key));
    expect(listed).toContain('purge');
  });

  it('[TRV-33] [IHM-70] offers to run by hand each task of the registry of the app, in its order, between the open incidents and the quotas', async () => {
    render(await AppStatusPage());

    const [incidents = 0, runTask = 0, quotas = 0] = [
      IncidentsSection,
      RunTaskSection,
      QuotasSection,
    ].map((section) => vi.mocked(section).mock.invocationCallOrder[0]);
    expect(runTask).toBeGreaterThan(incidents);
    expect(quotas).toBeGreaterThan(runTask);
    expect(vi.mocked(RunTaskSection).mock.calls[0]?.[0]).toStrictEqual({
      tasks: registry().map(({ key }) => key),
      run: runTaskNow,
    });
  });

  it('[TRV-46] [DET-11] shows the classification queue right after the pending work, before the tasks to run by hand', async () => {
    render(await AppStatusPage());

    const [pending = 0, classification = 0, runTask = 0] = [
      PendingSection,
      ClassificationSection,
      RunTaskSection,
    ].map((section) => vi.mocked(section).mock.invocationCallOrder[0]);
    expect(pending).toBeGreaterThan(0);
    expect(classification).toBeGreaterThan(pending);
    expect(runTask).toBeGreaterThan(classification);
  });

  it('[TRV-47] gives the installation check its action and the owner’s zone, in which it writes its date', async () => {
    render(await AppStatusPage());

    expect(vi.mocked(InstallationCheckSection).mock.calls[0]?.[0]).toStrictEqual({
      zone: 'America/New_York',
      start: startInstallationCheck,
    });
  });

  it('[TRV-46] reads nothing when the guard sends the visitor to the login page', async () => {
    harness.guardScreen.mockImplementation(async () => {
      await Promise.resolve();
      return redirect('/log-in?next=%2Fstatus');
    });

    await expect(AppStatusPage()).rejects.toMatchObject({
      digest: 'NEXT_REDIRECT;replace;/log-in?next=%2Fstatus;307;',
    });

    expect(harness.getDb).not.toHaveBeenCalled();
    for (const section of SECTIONS) {
      expect(section).not.toHaveBeenCalled();
    }
  });

  it('[IHM-70] [STA-44] offers the refetch of statistics after the open incidents and before the quotas', async () => {
    render(await AppStatusPage());

    expect(RefetchSection).toHaveBeenCalledExactlyOnceWith({}, undefined);
    const orders = [IncidentsSection, RefetchSection, QuotasSection].map(
      (section) => vi.mocked(section).mock.invocationCallOrder[0] ?? 0,
    );
    expect(orders.every((order) => order > 0)).toBe(true);
    expect(orders).toStrictEqual(orders.toSorted((left, right) => left - right));
  });
});
