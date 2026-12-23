import { render, screen } from '@testing-library/react';
import { redirect } from 'next/navigation';
import { describe, expect, it, vi } from 'vitest';

import { guardScreen } from '@/lib/navigation';

import HelpPage from './page';

// The guide and the installation blocks read the request and the database, and prove
// themselves in their own tests: here the page owns the path it passes, the order of its
// blocks, and that a redirect of the guard stops it. The guard proves itself on a database of
// its own (screen-guard.test.ts).
vi.mock(import('@/lib/navigation'), async (importOriginal) => ({
  ...(await importOriginal()),
  guardScreen: vi.fn(),
}));
const blocks = vi.hoisted(() => ({
  installation: vi.fn(() => <h2>Installation block</h2>),
  guide: vi.fn(() => <h2>Guide block</h2>),
}));
vi.mock(import('./installation-block'), () => ({ InstallationBlock: blocks.installation }));
vi.mock(import('./guide-block'), () => ({ GuideBlock: blocks.guide }));

describe('HelpPage', () => {
  it('[IHM-02] checks the session, then shows Help with the installation first, the guide, the documentation, the glossary and the version in this order', async () => {
    vi.mocked(guardScreen).mockResolvedValue({
      id: 4,
      device: 'Phone',
      openedAt: 0,
      passwordStatus: 'chosen',
    });

    render(await HelpPage());

    expect(guardScreen).toHaveBeenCalledExactlyOnceWith('/help');
    expect(screen.getAllByRole('heading').map((heading) => heading.textContent)).toStrictEqual([
      'Help',
      'Installation block',
      'Guide block',
      'Documentation and method',
      'Glossary',
      'About Egoscope',
    ]);
  });

  it('stops at the redirect of the guard, before it renders any block', async () => {
    blocks.installation.mockClear();
    // The real guard is async: its redirect rejects the promise it returns.
    vi.mocked(guardScreen).mockImplementation(async () => {
      await Promise.resolve();
      redirect('/log-in?next=%2Fhelp');
    });

    await expect(HelpPage()).rejects.toMatchObject({
      digest: 'NEXT_REDIRECT;replace;/log-in?next=%2Fhelp;307;',
    });
    expect(blocks.installation).not.toHaveBeenCalled();
  });
});
