import { redirect } from 'next/navigation';
import { isValidElement } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { guardScreen } from '@/lib/navigation';
import { toEpochMs } from '@/lib/time';

import { ImportBlock, importZoneStatement } from './import-block';
import ImportPage from './page';

import type { ReactElement, ReactNode } from 'react';

// The guard proves itself on a database of its own (screen-guard.test.ts): the page owns
// the path it passes, that it calls the guard first, and that a redirect of the guard stops it.
vi.mock(import('@/lib/navigation'), async (importOriginal) => ({
  ...(await importOriginal()),
  guardScreen: vi.fn(),
}));
const { getDb } = vi.hoisted(() => ({ getDb: vi.fn() }));
vi.mock(import('@/lib/db'), async (importOriginal) => ({ ...(await importOriginal()), getDb }));
// The block reads its request on a database of its own (import-block.test.tsx).
vi.mock(import('./import-block'), async (importOriginal) => ({
  ...(await importOriginal()),
  importZoneStatement: vi.fn(async () => {
    await Promise.resolve();
    return 'Times in Paris time';
  }),
}));

const AT = toEpochMs(Date.UTC(2026, 10, 23, 9));
const NOT_FOUND = 'NEXT_HTTP_ERROR_FALLBACK;404';

type Query = Readonly<Record<string, string | string[]>>;

/** The page at the segment `requestId` with the search parameters `query`. */
const pageOf = async (requestId: string, query: Query = {}) =>
  ImportPage({ params: Promise.resolve({ requestId }), searchParams: Promise.resolve(query) });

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

/** Checks that nothing was read for the page. */
function expectNothingRead(): void {
  expect(getDb).toHaveBeenCalledTimes(0);
  expect(importZoneStatement).toHaveBeenCalledTimes(0);
}

describe('ImportPage', () => {
  it.each([
    { what: 'the request', query: {}, path: '/backtests/12/import', importId: null },
    {
      what: 'the saved import that its address names',
      query: { import: '42' },
      path: '/backtests/12/import?import=42',
      importId: 42,
    },
  ])(
    '[IHM-28] [CL-IHM-04] checks the session with the path of $what, states the zone, then shows its block',
    async ({ query, path, importId }) => {
      vi.mocked(guardScreen).mockResolvedValue({
        id: 4,
        device: 'Phone',
        openedAt: AT,
        passwordStatus: 'chosen',
      });

      const elements = elementsOf(await pageOf('12', query));

      expect(guardScreen).toHaveBeenCalledExactlyOnceWith(path);
      expect(
        elements.filter(({ type }) => type === ImportBlock).map(({ props }) => props),
      ).toStrictEqual([{ address: { requestId: 12, importId } }]);
      expect(
        elements.flatMap(({ props }) =>
          'description' in props ? [[props['title'], props['description']]] : [],
        ),
      ).toStrictEqual([['Import', 'Times in Paris time']]);
    },
  );

  it.each<Readonly<{ what: string; requestId: string; query: Query }>>([
    { what: 'a request that is no number', requestId: 'abc', query: {} },
    { what: 'a request of zero', requestId: '0', query: {} },
    { what: 'an empty import', requestId: '7', query: { import: '' } },
    { what: 'an import written twice', requestId: '7', query: { import: ['4', '5'] } },
  ])(
    '[CL-IHM-19] is a missing page for $what, before any guard or read',
    async ({ requestId, query }) => {
      await expect(pageOf(requestId, query)).rejects.toMatchObject({ digest: NOT_FOUND });

      expect(guardScreen).not.toHaveBeenCalled();
      expectNothingRead();
    },
  );

  it('[TRV-58] stops at the redirect of the guard, before it reads anything', async () => {
    // The real guard is async: its redirect rejects the promise it returns.
    vi.mocked(guardScreen).mockImplementation(async () => {
      await Promise.resolve();
      redirect('/log-in?next=%2Fbacktests%2F7%2Fimport');
    });

    await expect(pageOf('7')).rejects.toMatchObject({
      digest: 'NEXT_REDIRECT;replace;/log-in?next=%2Fbacktests%2F7%2Fimport;307;',
    });
    expectNothingRead();
  });
});
