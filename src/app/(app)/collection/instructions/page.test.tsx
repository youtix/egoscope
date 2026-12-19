import { redirect } from 'next/navigation';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { toEpochMs } from '@/lib/time';

// The guard proves itself on a database of its own (screen-guard.test.ts): the page owns
// the path it passes. One mock for every fresh import of the page, since the file resets
// the modules for each lot.
const guardScreen = vi.fn();

// What `notFound()` throws, which Next.js answers with the not-found screen.
const NOT_FOUND = { digest: 'NEXT_HTTP_ERROR_FALLBACK;404' };
// What the page renders: the screen's view, a server component that reads the database.
const view = vi.fn();
const SCREEN = '/collection/instructions';

/** The Model instructions page of a build that serves `lot`, for a signed-in owner. */
async function pageOfLot(lot: '1' | '2') {
  vi.stubEnv('EGOSCOPE_LOT', lot);
  vi.resetModules();
  // Mocked afresh after the reset, so that the rest of the module, `isLotActive` among it,
  // reads the lot of this test.
  vi.doMock(import('@/lib/navigation'), async (importOriginal) => ({
    ...(await importOriginal()),
    guardScreen,
  }));
  // The screen's own view reads a database and has its own tests: the page owns the lot
  // check, the guard and the view it renders.
  vi.doMock(import('./model-instructions'), () => ({
    ModelInstructions: view,
  }));
  guardScreen.mockResolvedValue({
    id: 4,
    device: 'Phone',
    openedAt: toEpochMs(Date.UTC(2026, 10, 23, 9)),
    passwordStatus: 'chosen',
  });
  const { default: Page } = await import('./page');
  return Page;
}

describe('ModelInstructionsPage', () => {
  // Loads the page's modules once, outside the tests, as a static import does: each test
  // then imports them afresh for its lot, which takes milliseconds once they are loaded.
  beforeAll(async () => {
    await import('./page');
  });

  it('[IHM-16] answers not found while the lot is 1, before any session check', async () => {
    const Page = await pageOfLot('1');

    await expect(Page()).rejects.toMatchObject(NOT_FOUND);
    expect(guardScreen).not.toHaveBeenCalled();
  });

  it('[IHM-16] shows the instructions to a signed-in owner in Lot 2, after the guard of its path', async () => {
    const Page = await pageOfLot('2');

    expect(await Page()).toMatchObject({ type: view });
    expect(guardScreen).toHaveBeenCalledExactlyOnceWith(SCREEN);
  });

  it('stops at the redirect of the guard, before it renders its view', async () => {
    const Page = await pageOfLot('2');
    // The real guard is async: its redirect rejects the promise it returns.
    guardScreen.mockImplementation(async () => {
      await Promise.resolve();
      redirect('/log-in?next=%2Fcollection%2Finstructions');
    });

    await expect(Page()).rejects.toMatchObject({
      digest: 'NEXT_REDIRECT;replace;/log-in?next=%2Fcollection%2Finstructions;307;',
    });
  });
});
