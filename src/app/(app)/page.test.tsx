import assert from 'node:assert/strict';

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

// The block reads the database and has its own test (first-launch.test.tsx): the page owns
// that it shows the block. The stand-in answers at once, since a component that awaits cannot render in jsdom.
// @ts-expect-error -- the real component is async, its stand-in is not
vi.mock(import('./first-launch'), () => ({
  FirstLaunch: () => <p>The first-launch block</p>,
}));

/** The error that `redirect()` throws to the login page that returns to Home, which the guard's rejection carries. */
function redirection(): Error {
  try {
    redirect('/log-in?next=%2F');
  } catch (error) {
    assert.ok(error instanceof Error);
    return error;
  }
}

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

  it('[IHM-53] shows the first-launch block, the presentation and the getting-started guide, on Home', async () => {
    vi.mocked(guardScreen).mockResolvedValue({
      id: 4,
      device: 'Phone',
      openedAt: toEpochMs(Date.UTC(2026, 10, 23, 9)),
      passwordStatus: 'chosen',
    });

    render(await HomePage());

    expect(screen.getByText('The first-launch block')).toBeVisible();
  });

  it('[IHM-10] sends a device without a session to the login page, which returns to Home', async () => {
    // The real guard redirects from an async function, so it rejects and never throws at once.
    vi.mocked(guardScreen).mockRejectedValue(redirection());

    await expect(HomePage()).rejects.toMatchObject({
      digest: 'NEXT_REDIRECT;replace;/log-in?next=%2F;307;',
    });
    expect(guardScreen).toHaveBeenCalledExactlyOnceWith('/');
  });
});
