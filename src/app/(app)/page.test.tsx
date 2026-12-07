import { render, screen } from '@testing-library/react';
import { redirect } from 'next/navigation';
import { describe, expect, it, vi } from 'vitest';

import { guardScreen } from '@/lib/navigation';
import { toEpochMs } from '@/lib/time';

import HomePage from './page';

// The guard proves itself on a database of its own (screen-guard.test.ts): the page owns
// the path it passes, and that a redirect of the guard stops it.
vi.mock(import('@/lib/navigation'), async (importOriginal) => ({
  ...(await importOriginal()),
  guardScreen: vi.fn(),
}));

describe('HomePage', () => {
  it('[IHM-16] shows the placeholder of Home, with its title, to a signed-in owner', async () => {
    vi.mocked(guardScreen).mockResolvedValue({
      id: 4,
      device: 'Phone',
      openedAt: toEpochMs(Date.UTC(2026, 10, 23, 9)),
      passwordStatus: 'chosen',
    });

    render(await HomePage());

    expect(screen.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible();
    expect(guardScreen).toHaveBeenCalledExactlyOnceWith('/');
  });

  it('[IHM-10] sends a device without a session to the login page, which returns to Home', async () => {
    vi.mocked(guardScreen).mockImplementation(() => {
      redirect('/log-in?next=%2F');
    });

    await expect(HomePage()).rejects.toMatchObject({
      digest: 'NEXT_REDIRECT;replace;/log-in?next=%2F;307;',
    });
    expect(guardScreen).toHaveBeenCalledExactlyOnceWith('/');
  });
});
