import { describe, expect, it, vi } from 'vitest';

import ValidationPage from './page';
import { ValidationScreen } from './validation-screen';

// The guard proves itself on a database of its own (screen-guard.test.ts): the page owns the
// path it passes, that it calls the guard first, and that a refusal of the guard stops it.
// The screen reads the type, which validation-screen.test.tsx proves.
const harness = vi.hoisted(() => ({ guardScreen: vi.fn() }));
vi.mock(import('@/lib/navigation'), async (importOriginal) => ({
  ...(await importOriginal()),
  guardScreen: harness.guardScreen,
}));
vi.mock(import('./validation-screen'), () => ({
  ValidationScreen: vi.fn<typeof ValidationScreen>(),
}));

/** The page of the proposal `contract-dispute`. */
async function page() {
  return ValidationPage({
    params: Promise.resolve({ typeId: 'contract-dispute' }),
    searchParams: Promise.resolve({}),
  });
}

describe('the validation page', () => {
  it('[TAX-12] guards its own path, then gives the screen of the type it names', async () => {
    harness.guardScreen.mockReset().mockResolvedValue({ id: 4 });

    const shown = await page();

    expect(harness.guardScreen).toHaveBeenCalledExactlyOnceWith('/types/contract-dispute/validate');
    expect(shown).toMatchObject({ type: ValidationScreen, props: { typeId: 'contract-dispute' } });
  });

  it('[TRV-58] stops at a refusal of the guard, before the screen reads anything', async () => {
    harness.guardScreen.mockReset().mockImplementation(async () => {
      await Promise.resolve();
      throw new Error('Redirected to the log-in screen.');
    });

    await expect(page()).rejects.toThrow('Redirected to the log-in screen.');
    expect(harness.guardScreen).toHaveBeenCalledExactlyOnceWith('/types/contract-dispute/validate');
  });
});
