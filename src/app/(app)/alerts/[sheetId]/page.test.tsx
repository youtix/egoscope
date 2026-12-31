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

const AT = toEpochMs(Date.UTC(2026, 10, 17, 21, 10));
// What `notFound()` throws, which Next.js answers with the not-found screen.
const NOT_FOUND = { digest: 'NEXT_HTTP_ERROR_FALLBACK;404' };

/** The page of the sheet that the address segment `sheetId` names, in a build that serves `lot`. */
async function pageOf(lot: '1' | '2', sheetId: string) {
  vi.stubEnv('EGOSCOPE_LOT', lot);
  vi.resetModules();
  // Mocked afresh after the reset, so that the rest of the module, `isLotActive` among it,
  // reads the lot of this test.
  vi.doMock(import('@/lib/navigation'), async (importOriginal) => ({
    ...(await importOriginal()),
    guardScreen,
  }));
  vi.doMock(import('@/lib/db'), async (importOriginal) => ({ ...(await importOriginal()), getDb }));
  const { default: AlertSheetPage } = await import('./page');
  const { SheetBlock } = await import('./sheet-block');
  const element = await AlertSheetPage({
    params: Promise.resolve({ sheetId }),
    searchParams: Promise.resolve({}),
  });
  return { element, SheetBlock };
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

describe('AlertSheetPage', () => {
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
  });

  it('[IHM-34] checks the session with the path of the sheet, then shows the title, which defines the term, and the block of the sheet', async () => {
    signedIn();

    const { element, SheetBlock } = await pageOf('2', '12');

    expect(guardScreen).toHaveBeenCalledExactlyOnceWith('/alerts/12');
    const elements = elementsOf(element);
    expect(
      elements.filter((found) => found.type === SheetBlock).map((block) => block.props),
    ).toStrictEqual([{ sheetId: 12 }]);
    const title = elements.flatMap((found) => found.props['title'] ?? []);
    expect(title.map((found) => isValidElement(found) && found.props)).toStrictEqual([
      { term: 'alertSheet' },
    ]);
  });

  it.each(['abc', '0', '-1', '1.5', '2147483648'])(
    '[CL-IHM-19] is a missing page for the address %s, which names no sheet, before any guard or read',
    async (segment) => {
      signedIn();

      await expect(pageOf('2', segment)).rejects.toMatchObject(NOT_FOUND);

      expect(guardScreen).not.toHaveBeenCalled();
      expect(getDb).not.toHaveBeenCalled();
    },
  );

  it('stops at the redirect of the guard, before it reads anything', async () => {
    // The real guard is async: its redirect rejects the promise it returns.
    guardScreen.mockImplementation(async () => {
      await Promise.resolve();
      redirect('/log-in?next=%2Falerts%2F7');
    });

    await expect(pageOf('2', '7')).rejects.toMatchObject({
      digest: 'NEXT_REDIRECT;replace;/log-in?next=%2Falerts%2F7;307;',
    });
    expect(getDb).not.toHaveBeenCalled();
  });
});
