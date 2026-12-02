// The device copies of the screens that stay readable offline (IHM-57), which the service
// worker of src/app/sw.ts keeps in one cache and the page reads for the date of a copy. It
// runs in the browser only.

import { toEpochMs } from '@/lib/time';

import type { APPLY_NEW_VERSION_MESSAGE } from './update';
import type { EpochMs } from '@/lib/time';

/** The cache that holds the copies, apart from the static files of each build. */
export const SCREEN_COPIES_CACHE = 'egoscope-screens';

/** The header of a copy that holds the instant it was made, in milliseconds (IHM-57). */
const COPIED_AT_HEADER = 'x-egoscope-copied-at';

/** The message that asks the worker to reload every copy and replace each whole (CL-IHM-15). */
export const REFRESH_COPIES_MESSAGE = 'refresh-copies';

/**
 * The kind of the message that asks the worker to keep a copy of the screen at its `path`,
 * which the page moved to without loading a document (IHM-57).
 */
export const KEEP_COPY_MESSAGE = 'keep-copy';

/**
 * The attribute of the mark that a screen renders when the device must keep no copy of it,
 * a request no longer to do or a closed alert sheet: the worker then deletes its copy
 * (IHM-57, CL-IHM-15).
 */
export const NOT_KEPT_ATTRIBUTE = 'data-egoscope-not-kept';

/**
 * What the worker of src/app/sw.ts shares with the page: its messages, the cache of the
 * copies, the header of a copy's date and the mark of a screen not kept. The worker writes
 * them out under this type, which the compiler holds to the page's values: a value imported
 * from this module would bring React into the worker's script, which a worker cannot run.
 */
export type WorkerContract = Readonly<{
  applyNewVersionMessage: typeof APPLY_NEW_VERSION_MESSAGE;
  refreshCopiesMessage: typeof REFRESH_COPIES_MESSAGE;
  keepCopyMessage: typeof KEEP_COPY_MESSAGE;
  notKeptAttribute: typeof NOT_KEPT_ATTRIBUTE;
  screenCopiesCache: typeof SCREEN_COPIES_CACHE;
  copiedAtHeader: typeof COPIED_AT_HEADER;
}>;

/**
 * When the device copy of the screen at `url` was made, or null when the device holds
 * none, for the offline banner (IHM-57).
 */
export async function copyDate(url: string): Promise<EpochMs | null> {
  const copies = await caches.open(SCREEN_COPIES_CACHE);
  const copy = await copies.match(url);
  const copiedAt = copy?.headers.get(COPIED_AT_HEADER) ?? null;
  return copiedAt === null ? null : toEpochMs(Number(copiedAt));
}
