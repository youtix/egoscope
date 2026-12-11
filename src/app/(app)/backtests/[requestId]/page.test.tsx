import { redirect } from 'next/navigation';
import { isValidElement } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { guardScreen } from '@/lib/navigation';
import { toEpochMs } from '@/lib/time';

import RequestPage from './page';
import { PromptBlock } from './prompt-block';

import type { ReactElement, ReactNode } from 'react';

// The guard proves itself on a database of its own (screen-guard.test.ts): the page owns
// the path it passes, that it calls the guard first, and that a redirect of the guard stops it.
vi.mock(import('@/lib/navigation'), async (importOriginal) => ({
  ...(await importOriginal()),
  guardScreen: vi.fn(),
}));
const { getDb } = vi.hoisted(() => ({ getDb: vi.fn() }));
vi.mock(import('@/lib/db'), async (importOriginal) => ({ ...(await importOriginal()), getDb }));

const AT = toEpochMs(Date.UTC(2026, 10, 23, 9));
const NOT_FOUND = 'NEXT_HTTP_ERROR_FALLBACK;404';

/** The page of the request that the address segment `requestId` names. */
const pageOf = async (requestId: string) =>
  RequestPage({ params: Promise.resolve({ requestId }), searchParams: Promise.resolve({}) });

/** Whether `child` is a prompt block, which this test does not render: the block reads the request on its own database, which prompt-block.test.tsx proves. */
function isPromptBlock(child: ReactNode): child is ReactElement<{ requestId: number }> {
  return isValidElement(child) && child.type === PromptBlock;
}

/** The props of the prompt blocks among the children of the page. */
function promptBlocksOf(page: ReactNode): readonly { requestId: number }[] {
  return isValidElement<{ children: readonly ReactNode[] }>(page)
    ? page.props.children.filter(isPromptBlock).map((block) => block.props)
    : [];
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
  it('[IHM-27] checks the session with the path of the request, then shows its prompt block', async () => {
    signedIn();

    const page = await pageOf('12');

    expect(guardScreen).toHaveBeenCalledExactlyOnceWith('/backtests/12');
    expect(promptBlocksOf(page)).toStrictEqual([{ requestId: 12 }]);
  });

  it('[CL-IHM-19] is a missing page for an address that names no request, before any guard or read', async () => {
    signedIn();

    await expect(pageOf('abc')).rejects.toMatchObject({ digest: NOT_FOUND });

    expect(guardScreen).not.toHaveBeenCalled();
    expect(getDb).not.toHaveBeenCalled();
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
  });
});
