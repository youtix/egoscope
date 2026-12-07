import type { WorkerContract } from '@/lib/offline';

// The rules of the copies that the service worker of sw.ts keeps of the screens that stay
// readable offline (IHM-57, CL-IHM-15, CL-DSN-18): which screens it keeps, what an answer of
// the network does to a copy, and which screen a message of the page asks it to keep.

/**
 * What the page shares with the worker, written out as its type says: a value of
 * @/lib/offline would bring React into the worker's script, which a worker cannot run.
 */
export const PAGE: WorkerContract = {
  applyNewVersionMessage: 'apply-new-version',
  refreshCopiesMessage: 'refresh-copies',
  keepCopyMessage: 'keep-copy',
  notKeptAttribute: 'data-egoscope-not-kept',
  screenCopiesCache: 'egoscope-screens',
  copiedAtHeader: 'x-egoscope-copied-at',
};

// The answer of a screen whose object no longer exists, whose copy goes (CL-IHM-15).
const NOT_FOUND = 404;
// A screen under a loading state streams: Next.js answers 200 before the screen renders,
// and a redirect, a missing object or a failure that comes after the first part reaches the
// page inside the stream. React then leaves the part that failed to the browser, with the
// error's digest: `<!--$!--><template data-dgst="…">` within the first part, `$RX("B:1","…")`
// after it. A part that a client component leaves to the browser on purpose carries the
// digest BAILOUT_TO_CLIENT_SIDE_RENDERING, and is no failure.
const LEFT_TO_BROWSER =
  /\$RX\("[^"]*"(?:,"([^"]*)")?|<!--\$!--><template(?: data-dgst="([^"]*)")?/gu;
const RENDERED_BY_BROWSER = 'BAILOUT_TO_CLIENT_SIDE_RENDERING';
// The digest of `notFound()`: the screen's object no longer exists.
const OBJECT_GONE = 'NEXT_HTTP_ERROR_FALLBACK;404';
// The tag that Next.js adds for a `redirect()` that comes after the first part.
const STREAMED_REDIRECT = 'id="__next-page-redirect"';
// The mark that a screen renders when the device must keep no copy of it, as React writes
// an empty attribute.
const NOT_KEPT_MARK = `${PAGE.notKeptAttribute}=""`;
// The screens of module map section 3.3 whose Offline column says "cached" (IHM-57): Home,
// the players and a player's page, a profile, a case, a backtest request, More and, in
// Lot 2, an alert sheet. "new" is the static sibling of a player's identifier.
const KEPT_SCREENS: readonly RegExp[] = [
  /^\/$/u,
  /^\/players$/u,
  /^\/players\/(?!new$)[^/]+$/u,
  /^\/players\/[^/]+\/profiles\/[^/]+$/u,
  /^\/cases\/[^/]+$/u,
  /^\/backtests\/[^/]+$/u,
  /^\/more$/u,
  /^\/alerts\/[^/]+$/u,
];

/**
 * Whether the screen at `url` stays readable offline from its copy (IHM-57): a kept screen
 * at its own address. An address with a query, a search, a filter or a page of the players,
 * is a view that the network answers alone, so that the device keeps one copy per screen
 * and the reload of every copy at each connection does not grow with each search (CL-IHM-15).
 */
export function isKeptScreen(url: string): boolean {
  const { pathname, search } = new URL(url);
  return search === '' && KEPT_SCREENS.some((screen) => screen.test(pathname));
}

/** What an answer of the network does to the copy of its screen. */
export type CopyEffect = 'replace' | 'delete' | 'keep';

/**
 * What an answer of the network, its `status` and its `html`, does to the copy of its
 * screen: it replaces the copy when it is the whole screen rendered for the signed-in owner;
 * it deletes the copy when the screen's object no longer exists or the screen asks the
 * device to keep none of it; and it keeps the copy with its date when the screen did not
 * render whole, a redirect to the login page of an expired session or a failure of the
 * server, before the stream or inside it (IHM-57, IHM-11, CL-IHM-15, CL-DSN-18).
 */
export function copyEffect(
  status: Readonly<{ code: number; ok: boolean }>,
  html: string,
): CopyEffect {
  if (!status.ok) {
    return status.code === NOT_FOUND ? 'delete' : 'keep';
  }
  const failures = Array.from(
    html.matchAll(LEFT_TO_BROWSER),
    (part) => part[1] ?? part[2] ?? '',
  ).filter((digest) => digest !== RENDERED_BY_BROWSER);
  if (failures.includes(OBJECT_GONE) || html.includes(NOT_KEPT_MARK)) {
    return 'delete';
  }
  return failures.length > 0 || html.includes(STREAMED_REDIRECT) ? 'keep' : 'replace';
}

/** Whether `data` is the page's message that asks to keep the copy of the screen at `path`. */
function isKeepCopyMessage(data: unknown): data is Readonly<{ kind: string; path: string }> {
  return (
    typeof data === 'object' &&
    data !== null &&
    'kind' in data &&
    data.kind === PAGE.keepCopyMessage &&
    'path' in data &&
    typeof data.path === 'string'
  );
}

/**
 * The address of the screen that `data`, a message of the page, asks the worker at `origin`
 * to keep, a screen that the page moved to by its links (IHM-57, CA-TRV-38), when it is a
 * screen of this app that stays readable offline; else null.
 */
export function screenToKeep(origin: string, data: unknown): string | null {
  if (!isKeepCopyMessage(data)) {
    return null;
  }
  const url = new URL(data.path, origin);
  return url.origin === origin && isKeptScreen(url.href) ? url.href : null;
}

// How many copies the worker reloads at once as the page asks for all of them, each one a
// whole screen that the server renders: the first seconds after an opening stay light.
const COPY_RELOADS_AT_ONCE = 3;

/**
 * Runs `work` on each of `items`, the reload of a copy, three at a time, each one as soon as
 * an earlier one ends: the reload of every copy at an opening stays light (CL-IHM-15).
 */
export async function inTurns<T>(
  items: readonly T[],
  work: (item: T) => Promise<void>,
): Promise<void> {
  const waiting = [...items];
  const next = async (): Promise<void> => {
    const item = waiting.shift();
    if (item === undefined) {
      return;
    }
    await work(item);
    await next();
  };
  await Promise.all(Array.from({ length: COPY_RELOADS_AT_ONCE }, async () => next()));
}
