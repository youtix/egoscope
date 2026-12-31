import assert from 'node:assert/strict';

import { render, screen, within } from '@testing-library/react';
import { redirect } from 'next/navigation';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { guardScreen } from '@/lib/navigation';
import { toEpochMs } from '@/lib/time';

import HomePage from './page';
import { zoneStatement } from './zone-statement';

// The guard proves itself on a database of its own (screen-guard.test.ts): the page owns
// the path it passes, and that a redirect of the guard stops it.
vi.mock(import('@/lib/navigation'), async (importOriginal) => ({
  ...(await importOriginal()),
  guardScreen: vi.fn(),
}));

// The statement of the zone reads the setting, and proves itself in zone-statement.test.ts.
vi.mock(import('./zone-statement'), () => ({ zoneStatement: vi.fn() }));

// The blocks read the database, and each has its own test file beside it: the page owns that
// it shows them, in their order. The stand-ins answer at once, since a component that awaits
// cannot render in jsdom.
// @ts-expect-error -- the real component is async, its stand-in is not
vi.mock(import('./system-banners'), () => ({
  SystemBanners: () => <p>The system banners block</p>,
}));
// @ts-expect-error -- the real component is async, its stand-in is not
vi.mock(import('./last-updates'), () => ({
  LastUpdates: () => <p>The last-updates block</p>,
}));
// @ts-expect-error -- the real component is async, its stand-in is not
vi.mock(import('./todo-list'), () => ({
  TodoListBlock: () => <p>The to-do list block</p>,
}));
// @ts-expect-error -- the real component is async, its stand-in is not
vi.mock(import('./open-alerts'), () => ({
  OpenAlertsBlock: () => <p>The open alerts block</p>,
}));
// @ts-expect-error -- the real component is async, its stand-in is not
vi.mock(import('./first-launch'), () => ({
  FirstLaunch: () => <p>The first-launch block</p>,
}));

const SESSION = {
  id: 4,
  device: 'Phone',
  openedAt: toEpochMs(Date.UTC(2026, 10, 23, 9)),
  passwordStatus: 'chosen',
} as const;

// The banner reads the database and proves itself in in-progress-banner.test.tsx: here, that
// the page shows it, first, under its title (IHM-19). Each block of Home has its mock here.
// The stand-in is a synchronous component: the client render of this test cannot wait for an
// async one, which the real block is, so its type is not the real one.
// @ts-expect-error -- the stand-in returns an element, where the async block returns a promise of one
vi.mock(import('./in-progress-banner'), () => ({
  InProgressBanner: () => <p>Backtest in progress: a stand-in</p>,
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
  beforeEach(() => {
    vi.mocked(zoneStatement).mockResolvedValue('Times in Tokyo time');
  });

  it('[IHM-16] shows Home, with its title, to a signed-in owner', async () => {
    vi.mocked(guardScreen).mockResolvedValue(SESSION);

    render(await HomePage());

    expect(screen.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible();
    expect(guardScreen).toHaveBeenCalledExactlyOnceWith('/');
  });

  it('[IHM-53] shows the first-launch block, the presentation and the getting-started guide, on Home', async () => {
    vi.mocked(guardScreen).mockResolvedValue(SESSION);

    render(await HomePage());

    expect(screen.getByText('The first-launch block')).toBeVisible();
  });

  it('[IHM-20] shows the to-do list on Home, before the first-launch block', async () => {
    vi.mocked(guardScreen).mockResolvedValue(SESSION);

    render(await HomePage());

    expect(await screen.findByText('The to-do list block')).toBeVisible();
    expect(
      screen
        .getAllByText(/^The (?:to-do list|first-launch) block$/u)
        .map((block) => block.textContent),
    ).toStrictEqual(['The to-do list block', 'The first-launch block']);
  });

  it('[IHM-19] [IHM-40] shows the banner of a backtest in progress first, right under the title', async () => {
    vi.mocked(guardScreen).mockResolvedValue(SESSION);

    render(await HomePage());

    const title = screen.getByRole('heading', { level: 1, name: 'Home' });
    const banner = await screen.findByText('Backtest in progress: a stand-in');
    const todoList = await screen.findByText('The to-do list block');
    const firstLaunch = screen.getByText('The first-launch block');
    // Home's order is fixed (IHM-19): the title, the banner, then the other blocks. "After the
    // title" alone would hold for a banner moved below the blocks.
    expect(title.compareDocumentPosition(banner)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(banner.compareDocumentPosition(todoList)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(banner.compareDocumentPosition(firstLaunch)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('[CL-IHM-04] states the zone of its times once, in its header', async () => {
    vi.mocked(guardScreen).mockResolvedValue(SESSION);

    render(await HomePage());

    expect(within(screen.getByRole('banner')).getByText('Times in Tokyo time')).toBeVisible();
    expect(screen.getAllByText(/Times in/u)).toHaveLength(1);
  });

  it('[IHM-19] shows its blocks in the order of Home', async () => {
    vi.mocked(guardScreen).mockResolvedValue(SESSION);

    render(await HomePage());

    expect(
      screen
        .getAllByText(/^The .* block$|^Backtest in progress/u)
        .map((block) => block.textContent),
    ).toStrictEqual([
      'Backtest in progress: a stand-in',
      'The system banners block',
      'The to-do list block',
      'The open alerts block',
      'The last-updates block',
      'The first-launch block',
    ]);
  });

  it('[IHM-10] sends a device without a session to the login page, which returns to Home, and reads nothing', async () => {
    // The real guard redirects from an async function, so it rejects and never throws at once.
    vi.mocked(guardScreen).mockRejectedValue(redirection());

    await expect(HomePage()).rejects.toMatchObject({
      digest: 'NEXT_REDIRECT;replace;/log-in?next=%2F;307;',
    });
    expect(guardScreen).toHaveBeenCalledExactlyOnceWith('/');
    expect(zoneStatement).not.toHaveBeenCalled();
  });
});
