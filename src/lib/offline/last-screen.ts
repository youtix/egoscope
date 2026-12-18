'use client';

import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useRef } from 'react';

import type { Route } from 'next';

// The device's storage of the last screen shown and its scroll position (CL-IHM-06), which
// a logout erases with the rest (IHM-08).
const LAST_SCREEN_KEY = 'egoscope.last-screen';
// The address that the app opens on from its icon (src/app/manifest.ts) or its address.
const HOME = '/';

type LastScreen = Readonly<{ path: Route; scrollY: number }>;

// The last screen that this page restored as the app opened, from the restore until the
// owner moves to another screen.
const restored: { path: string | null } = { path: null };

const currentPath = (): string => `${location.pathname}${location.search}`;

/** Keeps the screen shown and its scroll position, as the app leaves the foreground. */
function keepLastScreen(): void {
  const last = { path: currentPath(), scrollY: Math.round(globalThis.scrollY) };
  localStorage.setItem(LAST_SCREEN_KEY, JSON.stringify(last));
}

/** Whether `path` is an address of this app, never of another site. */
const isAppPath = (path: string): path is Route =>
  path.startsWith(HOME) && new URL(path, location.origin).origin === location.origin;

/** Whether `value` is a last screen as `keepLastScreen` keeps it. */
function isLastScreen(value: unknown): value is LastScreen {
  return (
    typeof value === 'object' &&
    value !== null &&
    'path' in value &&
    'scrollY' in value &&
    typeof value.path === 'string' &&
    isAppPath(value.path) &&
    typeof value.scrollY === 'number'
  );
}

/** The last screen that the device kept, or null when it holds none or something else. */
function keptLastScreen(): LastScreen | null {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(LAST_SCREEN_KEY) ?? 'null');
    return isLastScreen(kept) ? { path: kept.path, scrollY: kept.scrollY } : null;
  } catch {
    return null;
  }
}

/**
 * Whether this page opens the app: a document loaded at Home, from the app's icon or its
 * address, and still there; never a reload, a move back, a link to another screen, which
 * opens its target, nor the move to Home after a login, which opens the screen asked for
 * (IHM-11).
 */
function isOpeningTheApp(): boolean {
  const [entry] = performance.getEntriesByType('navigation');
  return (
    currentPath() === HOME &&
    entry?.name === location.href &&
    'type' in entry &&
    entry.type === 'navigate'
  );
}

/**
 * Brings the owner back where they were (IHM-41, CL-IHM-06): the app keeps the screen
 * shown and its scroll position each time it leaves the foreground, and when it opens on
 * Home again, even after the phone closed it in the background, it shows that screen at
 * that position. A device that holds none, after installation or a logout, stays on Home,
 * and so does one whose last screen's object no longer exists (`LastScreenGone`), or whose
 * last restore never reached its screen, so that the link of the offline page leads Home
 * (TRV-22).
 */
export function useLastScreen(): void {
  const router = useRouter();
  const pathname = usePathname();
  const restoring = useRef<LastScreen | null>(null);

  useEffect(() => {
    const last = keptLastScreen();
    if (last !== null && isOpeningTheApp()) {
      // Taken out as the restore starts, and kept again as the app next leaves the
      // foreground: a restore that never reaches its screen, such as one that ends on the
      // offline page, leaves nothing to restore at the next opening, whose Home stays.
      localStorage.removeItem(LAST_SCREEN_KEY);
      restoring.current = last;
      restored.path = last.path;
      if (last.path !== HOME) {
        router.replace(last.path, { scroll: false });
      }
    }
    const left = () => {
      if (document.visibilityState === 'hidden') {
        keepLastScreen();
      }
    };
    document.addEventListener('visibilitychange', left);
    globalThis.addEventListener('pagehide', keepLastScreen);
    return () => {
      document.removeEventListener('visibilitychange', left);
      globalThis.removeEventListener('pagehide', keepLastScreen);
    };
  }, [router]);

  useEffect(() => {
    const last = restoring.current;
    const path = currentPath();
    // A move to another screen after the restore.
    if (last === null && path !== restored.path) {
      restored.path = null;
    }
    if (last?.path !== path) {
      return;
    }
    restoring.current = null;
    globalThis.scrollTo(0, last.scrollY);
  }, [pathname]);
}

/**
 * Opens Home in place of the screen of an object that no longer exists when that screen is
 * the last screen that the app restored as it opened (CL-IHM-06); that screen shows itself
 * when a link leads to it (CL-IHM-19). The screen of a missing object renders it; it shows
 * nothing.
 */
export function LastScreenGone(): null {
  const router = useRouter();
  useEffect(() => {
    if (restored.path !== currentPath()) {
      return;
    }
    restored.path = null;
    router.replace(HOME);
  }, [router]);
  return null;
}
