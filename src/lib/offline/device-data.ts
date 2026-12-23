// The erasure of what the device keeps for the owner. It runs in the browser only.

import { clearDeviceDrafts } from '@/lib/device-drafts';

import { SCREEN_COPIES_CACHE } from './screen-copies';

/**
 * The cookie that the erase step of the login page sets for a short while beside the expiry
 * of the session's, after a session that the owner ended: a browser that honors
 * Clear-Site-Data removes it with the rest, and the login page that finds it has the device
 * erase its data in script, for a browser that ignores that header (IHM-08, DSN-33). Only
 * the server sets it, so that no link can erase a device's data.
 */
export const ERASE_DEVICE_DATA_COOKIE = '__Host-egoscope-erase';

/**
 * How long, in seconds, the login page has the device erase its data in script after a
 * session that the owner ended: enough for the login page that the logout or the erase step
 * opens (IHM-08, DSN-33, CL-IHM-10).
 */
export const ERASE_DEVICE_DATA_COOKIE_SECONDS = 300;

/**
 * Erases every piece of data that this device keeps for the owner: the copies of the
 * screens, the device copies of the drafts, and its storage, the last screen and its
 * scroll position among them (IHM-08, IHM-59, DSN-33, CL-IHM-06, CL-IHM-10). Each part is
 * erased on its own, so that a part that the browser refuses to reach leaves the others
 * erased. The static files of the build, which hold no data, stay for the next login.
 * Called at logout and at the next contact after a session that the owner ended elsewhere.
 */
export async function clearDeviceData(): Promise<void> {
  const steps: readonly (() => Promise<unknown> | undefined)[] = [
    async () => caches.delete(SCREEN_COPIES_CACHE),
    clearDeviceDrafts,
    () => {
      localStorage.clear();
    },
    () => {
      sessionStorage.clear();
    },
  ];
  await Promise.allSettled(
    steps.map(async (step) => {
      await step();
    }),
  );
}
