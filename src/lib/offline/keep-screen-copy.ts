'use client';

import { usePathname } from 'next/navigation';
import { useEffect, useRef } from 'react';

import { KEEP_COPY_MESSAGE } from './screen-copies';

/** Asks the app's active worker, once there is one, to keep a copy of the screen at `path`. */
async function askToKeep(path: string): Promise<void> {
  const { active } = await navigator.serviceWorker.ready;
  active?.postMessage({ kind: KEEP_COPY_MESSAGE, path });
}

/**
 * Has the worker keep a copy of each screen that the owner moves to inside the app (IHM-57,
 * CA-TRV-38): a move by the app's links loads the screen's data alone, which the worker never
 * keeps, so the page asks the worker to load the screen itself, which it keeps when the
 * screen stays readable offline, even before the worker controls the page. The screen that
 * opened the page needs no message: the worker kept it as it answered.
 */
export function useKeepScreenCopy(): void {
  const pathname = usePathname();
  // The screen that opened the page, until the first move.
  const opened = useRef<string | null>(pathname);

  useEffect(() => {
    if (pathname === opened.current || !('serviceWorker' in navigator)) {
      return;
    }
    // From the first move on, every screen shown is one that the page moved to.
    opened.current = null;
    void askToKeep(`${location.pathname}${location.search}`);
  }, [pathname]);
}
