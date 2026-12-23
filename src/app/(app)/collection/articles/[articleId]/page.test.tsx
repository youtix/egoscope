import { redirect } from 'next/navigation';
import { isValidElement } from 'react';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { toEpochMs } from '@/lib/time';

import type { ReactElement, ReactNode } from 'react';

// The guard proves itself on a database of its own (screen-guard.test.ts): the page owns
// the path it passes, that it calls the guard first, and that a redirect of the guard
// stops it. One mock for every fresh import of the page, since the file resets the
// modules for each lot.
const guardScreen = vi.fn();
const { getDb } = vi.hoisted(() => ({ getDb: vi.fn() }));
const zoneStatement = vi.fn(async () => {
  await Promise.resolve();
  return 'Times in Paris time';
});

const AT = toEpochMs(Date.UTC(2026, 10, 23, 9));
// What `notFound()` throws, which Next.js answers with the not-found screen.
const NOT_FOUND = { digest: 'NEXT_HTTP_ERROR_FALLBACK;404' };

/** The page of the article that the address segment `articleId` names, in a build that serves `lot`. */
async function pageOf(lot: '1' | '2', articleId: string) {
  vi.stubEnv('EGOSCOPE_LOT', lot);
  vi.resetModules();
  // Mocked afresh after the reset, so that the rest of the module, `isLotActive` among it,
  // reads the lot of this test.
  vi.doMock(import('@/lib/navigation'), async (importOriginal) => ({
    ...(await importOriginal()),
    guardScreen,
  }));
  vi.doMock(import('@/lib/db'), async (importOriginal) => ({ ...(await importOriginal()), getDb }));
  vi.doMock(import('./zone-statement'), () => ({ zoneStatement }));
  const { default: ArticlePage } = await import('./page');
  const { ArticleBlock } = await import('./article-block');
  const element = await ArticlePage({
    params: Promise.resolve({ articleId }),
    searchParams: Promise.resolve({}),
  });
  return { element, ArticleBlock };
}

/** The elements among `node` and its descendants, depth first. */
function elementsOf(node: ReactNode): readonly ReactElement<Record<string, unknown>>[] {
  if (Array.isArray(node)) {
    return node.flatMap((child: ReactNode) => elementsOf(child));
  }
  if (!isValidElement<Record<string, unknown> & { children?: ReactNode }>(node)) {
    return [];
  }
  return [node, ...elementsOf(node.props.children)];
}

/** A device with an open session. */
function signedIn(): void {
  guardScreen.mockResolvedValue({
    id: 4,
    device: 'Phone',
    openedAt: AT,
    passwordStatus: 'chosen',
  });
}

describe('ArticlePage', () => {
  // Loads the page's modules once, outside the tests, as a static import does: each test
  // then imports them afresh for its lot, which takes milliseconds once they are loaded.
  beforeAll(async () => {
    await import('./page');
  });

  it('[IHM-16] answers not found while the lot is 1, before any session check or read', async () => {
    signedIn();

    await expect(pageOf('1', '12')).rejects.toMatchObject(NOT_FOUND);

    expect(guardScreen).not.toHaveBeenCalled();
    expect(getDb).not.toHaveBeenCalled();
    expect(zoneStatement).not.toHaveBeenCalled();
  });

  it('[DET-54] [CL-IHM-04] checks the session with the path of the article, then shows its title, the statement of the zone and its block', async () => {
    signedIn();

    const { element, ArticleBlock } = await pageOf('2', '12');

    expect(guardScreen).toHaveBeenCalledExactlyOnceWith('/collection/articles/12');
    const elements = elementsOf(element);
    expect(
      elements.filter((found) => found.type === ArticleBlock).map((block) => block.props),
    ).toStrictEqual([{ articleId: 12 }]);
    expect(elements.flatMap((found) => found.props['description'] ?? [])).toStrictEqual([
      'Times in Paris time',
    ]);
    const title = elements.flatMap((found) => found.props['title'] ?? []);
    expect(title.map((found) => isValidElement(found) && found.props)).toStrictEqual([
      { term: 'article' },
    ]);
  });

  it('[CL-IHM-19] [CL-DSN-05] is a missing page for an address that names no article, before any guard or read', async () => {
    signedIn();

    await expect(pageOf('2', 'abc')).rejects.toMatchObject(NOT_FOUND);

    expect(guardScreen).not.toHaveBeenCalled();
    expect(getDb).not.toHaveBeenCalled();
    expect(zoneStatement).not.toHaveBeenCalled();
  });

  it('stops at the redirect of the guard, before it reads anything', async () => {
    // The real guard is async: its redirect rejects the promise it returns.
    guardScreen.mockImplementation(async () => {
      await Promise.resolve();
      redirect('/log-in?next=%2Fcollection%2Farticles%2F7');
    });

    await expect(pageOf('2', '7')).rejects.toMatchObject({
      digest: 'NEXT_REDIRECT;replace;/log-in?next=%2Fcollection%2Farticles%2F7;307;',
    });
    expect(getDb).not.toHaveBeenCalled();
    expect(zoneStatement).not.toHaveBeenCalled();
  });
});
