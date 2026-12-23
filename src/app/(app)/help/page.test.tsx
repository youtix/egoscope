import { redirect } from 'next/navigation';
import { describe, expect, it, vi } from 'vitest';

import { guardScreen } from '@/lib/navigation';
import { toEpochMs } from '@/lib/time';
import { PageHeader } from '@/lib/ui';

import { AboutBlock } from './about-block';
import { DocumentationBlock } from './documentation-block';
import { GlossaryBlock } from './glossary-block';
import { GuideBlock } from './guide-block';
import { InstallationBlock } from './installation-block';
import HelpPage from './page';

// The blocks read the request and the database and prove themselves in their own tests: here
// the page owns the path it passes, the title and the order of its blocks, and that a redirect
// of the guard stops it. The guard proves itself on a database of its own
// (screen-guard.test.ts). The blocks are server components that wait for the request, so the
// test reads the tree the page returns instead of rendering it.
vi.mock(import('@/lib/navigation'), async (importOriginal) => ({
  ...(await importOriginal()),
  guardScreen: vi.fn(),
}));

describe('HelpPage', () => {
  it('[IHM-02] checks the session, then shows Help with the installation first, the guide, the documentation, the glossary and the version in this order', async () => {
    vi.mocked(guardScreen).mockResolvedValue({
      id: 4,
      device: 'Phone',
      openedAt: toEpochMs(0),
      passwordStatus: 'chosen',
    });

    const page = await HelpPage();

    expect(guardScreen).toHaveBeenCalledExactlyOnceWith('/help');
    expect(page).toMatchObject({
      props: {
        children: [
          { type: PageHeader, props: { title: 'Help' } },
          { type: InstallationBlock },
          { type: GuideBlock },
          { type: DocumentationBlock },
          { type: GlossaryBlock },
          { type: AboutBlock },
        ],
      },
    });
  });

  it('stops at the redirect of the guard, before it builds any block', async () => {
    // The real guard is async: its redirect rejects the promise it returns.
    vi.mocked(guardScreen).mockImplementation(async () => {
      await Promise.resolve();
      redirect('/log-in?next=%2Fhelp');
    });

    await expect(HelpPage()).rejects.toMatchObject({
      digest: 'NEXT_REDIRECT;replace;/log-in?next=%2Fhelp;307;',
    });
  });
});
