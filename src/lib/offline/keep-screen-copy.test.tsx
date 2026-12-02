import { renderHook, waitFor } from '@testing-library/react';
import { usePathname } from 'next/navigation';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { useKeepScreenCopy } from './keep-screen-copy';

vi.mock(import('next/navigation'), async (importOriginal) => ({
  ...(await importOriginal()),
  usePathname: vi.fn(),
}));

/** The owner showing `path` in the app, as the router of Next.js moves to it. */
function show(path: string): void {
  history.replaceState(null, '', path);
  vi.mocked(usePathname).mockReturnValue(new URL(path, location.origin).pathname);
}

/** The browser's service workers, whose active worker, once ready, takes the page's messages. */
function activeWorker() {
  const postMessage = vi.fn<(message: unknown) => void>();
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: { ready: Promise.resolve({ active: { postMessage } }) },
  });
  onTestFinished(() => {
    Reflect.deleteProperty(navigator, 'serviceWorker');
  });
  return postMessage;
}

describe('useKeepScreenCopy', () => {
  afterEach(() => {
    show('/');
  });

  it('[IHM-57] [CA-TRV-38] asks the worker to keep each screen that the owner moves to, Home included, never the one that opened the page', async () => {
    const posted = activeWorker();
    show('/');
    const view = renderHook(() => {
      useKeepScreenCopy();
    });

    show('/players?team=foxes');
    view.rerender();
    show('/');
    view.rerender();

    await waitFor(() => {
      expect(posted.mock.calls).toStrictEqual([
        [{ kind: 'keep-copy', path: '/players?team=foxes' }],
        [{ kind: 'keep-copy', path: '/' }],
      ]);
    });
  });

  it('asks nothing in a browser that runs no worker', () => {
    show('/');
    const view = renderHook(() => {
      useKeepScreenCopy();
    });

    show('/players');

    expect(() => {
      view.rerender();
    }).not.toThrow();
  });

  it('asks nothing of a worker that is not active yet', async () => {
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: { ready: Promise.resolve({ active: null }) },
    });
    onTestFinished(() => {
      Reflect.deleteProperty(navigator, 'serviceWorker');
    });
    show('/');
    const view = renderHook(() => {
      useKeepScreenCopy();
    });
    show('/players');

    view.rerender();

    await expect(navigator.serviceWorker.ready).resolves.toStrictEqual({ active: null });
  });
});
