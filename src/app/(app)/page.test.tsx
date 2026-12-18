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

// The banner reads the database and proves itself in in-progress-banner.test.tsx: here, that
// the page shows it, first, under its title (IHM-19). Each block of Home has its mock here.
// The stand-in is a synchronous component: the client render of this test cannot wait for an
// async one, which the real block is, so its type is not the real one.
// @ts-expect-error -- the stand-in returns an element, where the async block returns a promise of one
vi.mock(import('./in-progress-banner'), () => ({
  InProgressBanner: () => <p>Backtest in progress: a stand-in</p>,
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

  it('[IHM-19] [IHM-40] shows the banner of a backtest in progress first, right under the title', async () => {
    vi.mocked(guardScreen).mockResolvedValue({
      id: 4,
      device: 'Phone',
      openedAt: toEpochMs(Date.UTC(2026, 10, 23, 9)),
      passwordStatus: 'chosen',
    });

    render(await HomePage());

    const title = screen.getByRole('heading', { level: 1, name: 'Home' });
    const banner = await screen.findByText('Backtest in progress: a stand-in');
    expect(title.compareDocumentPosition(banner)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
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
