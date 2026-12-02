import { render, screen } from '@testing-library/react';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { toEpochMs } from '@/lib/time';

// The guard proves itself on a database of its own (screen-guard.test.ts): the page owns
// the path it passes. One mock for every fresh import of the page, since the file resets
// the modules for each lot.
const guardScreen = vi.fn();

// What `notFound()` throws, which Next.js answers with the not-found screen.
const NOT_FOUND = { digest: 'NEXT_HTTP_ERROR_FALLBACK;404' };

/** The Alerts screen of a build that serves `lot`, for a signed-in owner. */
async function alertsOfLot(lot: '1' | '2') {
  vi.stubEnv('EGOSCOPE_LOT', lot);
  vi.resetModules();
  // Mocked afresh after the reset, so that the rest of the module, `isLotActive` among it,
  // reads the lot of this test.
  vi.doMock(import('@/lib/navigation'), async (importOriginal) => ({
    ...(await importOriginal()),
    guardScreen,
  }));
  guardScreen.mockResolvedValue({
    id: 4,
    device: 'Phone',
    openedAt: toEpochMs(Date.UTC(2026, 10, 23, 9)),
    passwordStatus: 'chosen',
  });
  const { default: AlertsPage } = await import('./page');
  return AlertsPage;
}

describe('AlertsPage', () => {
  // Loads the page's modules once, outside the tests, as a static import does: each test
  // then imports them afresh for its lot, which takes milliseconds once they are loaded.
  beforeAll(async () => {
    await import('./page');
  });

  it('[IHM-16] answers not found while the lot is 1, before any session check', async () => {
    const AlertsPage = await alertsOfLot('1');

    await expect(AlertsPage()).rejects.toMatchObject(NOT_FOUND);
    expect(guardScreen).not.toHaveBeenCalled();
  });

  it('[IHM-16] shows the placeholder of Alerts, with its title, to a signed-in owner in Lot 2', async () => {
    const AlertsPage = await alertsOfLot('2');

    render(await AlertsPage());

    expect(screen.getByRole('heading', { level: 1, name: 'Alerts' })).toBeVisible();
    expect(guardScreen).toHaveBeenCalledExactlyOnceWith('/alerts');
  });
});
