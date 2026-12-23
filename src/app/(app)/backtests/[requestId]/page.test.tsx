import { redirect } from 'next/navigation';
import { isValidElement } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { guardScreen } from '@/lib/navigation';
import { toEpochMs } from '@/lib/time';

import { AttachedEventsBlock } from './attached-events-block';
import RequestPage from './page';
import { PromptBlock } from './prompt-block';
import { RequestBlock, requestZoneStatement } from './request-block';

import type { ReactElement, ReactNode } from 'react';

// The guard proves itself on a database of its own (screen-guard.test.ts): the page owns
// the path it passes, that it calls the guard first, and that a redirect of the guard stops it.
vi.mock(import('@/lib/navigation'), async (importOriginal) => ({
  ...(await importOriginal()),
  guardScreen: vi.fn(),
}));
const { getDb } = vi.hoisted(() => ({ getDb: vi.fn() }));
vi.mock(import('@/lib/db'), async (importOriginal) => ({ ...(await importOriginal()), getDb }));
// The block reads its request on a database of its own (request-block.test.tsx).
vi.mock(import('./request-block'), async (importOriginal) => ({
  ...(await importOriginal()),
  requestZoneStatement: vi.fn(async () => {
    await Promise.resolve();
    return 'Times in Paris time';
  }),
}));

const AT = toEpochMs(Date.UTC(2026, 10, 23, 9));
const NOT_FOUND = 'NEXT_HTTP_ERROR_FALLBACK;404';

/** The page of the request that the address segment `requestId` names. */
const pageOf = async (requestId: string) =>
  RequestPage({ params: Promise.resolve({ requestId }), searchParams: Promise.resolve({}) });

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
  vi.mocked(guardScreen).mockResolvedValue({
    id: 4,
    device: 'Phone',
    openedAt: AT,
    passwordStatus: 'chosen',
  });
}

describe('RequestPage', () => {
  it('[IHM-27] [CL-IHM-04] checks the session with the path of the request, states the zone, then shows its request block, its prompt block and its attached events block', async () => {
    signedIn();

    const elements = elementsOf(await pageOf('12'));

    expect(guardScreen).toHaveBeenCalledExactlyOnceWith('/backtests/12');
    expect(
      elements.filter((element) => element.type === RequestBlock).map((block) => block.props),
    ).toStrictEqual([{ requestId: 12 }]);
    expect(
      elements.filter((element) => element.type === PromptBlock).map((block) => block.props),
    ).toStrictEqual([{ requestId: 12 }]);
    expect(
      elements
        .filter((element) => element.type === AttachedEventsBlock)
        .map((block) => block.props),
    ).toStrictEqual([{ requestId: 12 }]);
    expect(elements.flatMap((element) => element.props['description'] ?? [])).toStrictEqual([
      'Times in Paris time',
    ]);
  });

  it('[CL-IHM-19] is a missing page for an address that names no request, before any guard or read', async () => {
    signedIn();

    await expect(pageOf('abc')).rejects.toMatchObject({ digest: NOT_FOUND });

    expect(guardScreen).not.toHaveBeenCalled();
    expect(getDb).not.toHaveBeenCalled();
    expect(requestZoneStatement).not.toHaveBeenCalled();
  });

  it('stops at the redirect of the guard, before it reads anything', async () => {
    // The real guard is async: its redirect rejects the promise it returns.
    vi.mocked(guardScreen).mockImplementation(async () => {
      await Promise.resolve();
      redirect('/log-in?next=%2Fbacktests%2F7');
    });

    await expect(pageOf('7')).rejects.toMatchObject({
      digest: 'NEXT_REDIRECT;replace;/log-in?next=%2Fbacktests%2F7;307;',
    });
    expect(getDb).not.toHaveBeenCalled();
    expect(requestZoneStatement).not.toHaveBeenCalled();
  });
});
