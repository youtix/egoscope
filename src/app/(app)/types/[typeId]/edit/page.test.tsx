import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { EditScreen } from './edit-screen';
import EditTypeSheetPage from './page';

// The guard proves itself on a database of its own (screen-guard.test.ts): the page owns the
// path it passes, and that a refusal of the guard stops it. The screen below the header,
// which edit-screen.test.tsx proves, is only asked for the type it is given.
const harness = vi.hoisted(() => ({ guardScreen: vi.fn() }));
vi.mock(import('@/lib/navigation'), async (importOriginal) => ({
  ...(await importOriginal()),
  guardScreen: harness.guardScreen,
}));
vi.mock(import('./edit-screen'), () => ({ EditScreen: vi.fn<typeof EditScreen>() }));

const TYPE_ID = 'bench-dispute';

/** The page of the type, as Next.js renders it. */
async function renderPage(): Promise<void> {
  render(
    await EditTypeSheetPage({
      params: Promise.resolve({ typeId: TYPE_ID }),
      searchParams: Promise.resolve({}),
    }),
  );
}

describe('the edit page of a type sheet', () => {
  it('[TRV-58] [IHM-10] guards the edit screen of the type, then shows its header and the screen of the type', async () => {
    harness.guardScreen.mockResolvedValue({ id: 4 });

    await renderPage();

    expect(harness.guardScreen).toHaveBeenCalledWith('/types/bench-dispute/edit');
    expect(screen.getByRole('heading', { level: 1, name: 'Edit the type sheet' })).toBeVisible();
    expect(vi.mocked(EditScreen).mock.calls.map(([props]) => props)).toStrictEqual([
      { typeId: TYPE_ID },
    ]);
  });

  it('[TRV-58] renders nothing when the guard sends the device away', async () => {
    harness.guardScreen.mockRejectedValue(new Error('NEXT_REDIRECT'));

    await expect(renderPage()).rejects.toThrow('NEXT_REDIRECT');
    expect(screen.queryByRole('heading')).not.toBeInTheDocument();
  });
});
