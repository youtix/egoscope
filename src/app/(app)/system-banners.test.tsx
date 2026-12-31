import { act, render, screen } from '@testing-library/react';
import axe from 'axe-core';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase } from '@/lib/db';
import { DATABASE_TEST_TIMEOUT_MS, setOwnerParam } from '@/lib/testing';

import { SystemBanners } from './system-banners';

import type { Database, getDb } from '@/lib/db';

// The database that `getDb()` gives the block, and the zone of the device, which the browser
// gives the time module.
const harness = vi.hoisted(() => ({
  getDb: vi.fn<typeof getDb>(),
  deviceTimeZone: vi.fn<() => string>(),
}));
vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDb: harness.getDb,
}));
vi.mock(import('@/lib/time'), async (importOriginal) => ({
  ...(await importOriginal()),
  deviceTimeZone: harness.deviceTimeZone,
}));

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const NEW_VERSION = 'New version availableReload the app';
const OFFER =
  'This device is set to New York time, and the app shows times in Tokyo time.Switch to New York timeKeep Tokyo time';

/** The browser's registration of the app's worker, with a new version beside it or none. */
function browserWorker(hasNewVersion: boolean): void {
  const registration = Object.assign(new EventTarget(), {
    active: new EventTarget(),
    installing: null,
    waiting: hasNewVersion ? new EventTarget() : null,
    update: vi.fn<() => Promise<void>>().mockResolvedValue(),
  });
  const register = vi.fn<() => Promise<unknown>>().mockResolvedValue(registration);
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { register } });
  onTestFinished(() => {
    Reflect.deleteProperty(navigator, 'serviceWorker');
  });
}

/** The block as Home renders it, once the device has read its worker. */
async function shown(): Promise<HTMLElement> {
  const block = await SystemBanners();
  const { container } = render(block);
  await act(async () => {
    await Promise.resolve();
  });
  return container;
}

const banners = () => screen.queryAllByRole('status').map((banner) => banner.textContent);

describe('SystemBanners', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  // The owner's setting is Tokyo time, which is not its default.
  beforeEach(async () => {
    const database = await createTestDatabase();
    onTestFinished(database.close);
    db = database.db;
    harness.getDb.mockResolvedValue({ ok: true, db });
    await setOwnerParam(db, 'display.timeZone', 'Asia/Tokyo');
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[IHM-19] [IHM-03] shows the banner of a new version, alone on a device in the zone of the setting', async () => {
    browserWorker(true);
    harness.deviceTimeZone.mockReturnValue('Asia/Tokyo');

    await shown();

    expect(banners()).toStrictEqual([NEW_VERSION]);
  });

  it('[IHM-19] [CL-IHM-05] shows the time-zone offer, which names the setting, alone while the app has no new version', async () => {
    browserWorker(false);
    harness.deviceTimeZone.mockReturnValue('America/New_York');

    await shown();

    expect(banners()).toStrictEqual([OFFER]);
    expect(screen.getByRole('link', { name: 'Switch to New York time' })).toHaveAttribute(
      'href',
      '/settings/display?zone=America%2FNew_York',
    );
  });

  it('[IHM-19] shows the new version before the time-zone offer when both hold', async () => {
    browserWorker(true);
    harness.deviceTimeZone.mockReturnValue('America/New_York');

    const container = await shown();

    expect(banners()).toStrictEqual([NEW_VERSION, OFFER]);
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[IHM-19] renders nothing at all with nothing to report', async () => {
    browserWorker(false);
    harness.deviceTimeZone.mockReturnValue('Asia/Tokyo');

    await expect(shown()).resolves.toBeEmptyDOMElement();
  });

  it('[IHM-19] [TEL-25] shows the Telegram banners of Lot 2 after the two others', async () => {
    await setOwnerParam(db, 'notifications.enabled', false);
    browserWorker(true);
    harness.deviceTimeZone.mockReturnValue('America/New_York');
    vi.stubEnv('EGOSCOPE_LOT', '2');
    vi.resetModules();
    const { SystemBanners: Lot2Banners } = await import('./system-banners');

    render(await Lot2Banners());
    await act(async () => {
      await Promise.resolve();
    });

    expect(banners()).toStrictEqual([
      NEW_VERSION,
      OFFER,
      'Notifications are paused: nothing is sent to Telegram.Open the notification settings',
    ]);
  });

  it('[IHM-19] leaves a server without a database to the error screen', async () => {
    harness.getDb.mockResolvedValue({ ok: false, error: { kind: 'database-not-configured' } });

    await expect(SystemBanners()).rejects.toThrow(
      "The server cannot read the owner's time zone: database-not-configured.",
    );
  });
});
