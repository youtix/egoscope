'use server';

import { refresh } from 'next/cache';

import { getDb } from '@/lib/db';
import { logger } from '@/lib/log';
import { guardScreen, paths } from '@/lib/navigation';
import { setUiSetting } from '@/lib/params';
import { sentence } from '@/lib/wording';

/**
 * What the form of "Reopen the guide" shows: that the guide shows again, with the version
 * that the save gave; that the app cannot save now; or, after a refused save, the guide as
 * it now stands for every device with the version that a new save carries (CL-IHM-18).
 */
export type ReopenGuideState = Readonly<{
  reopened?: Readonly<{ version: number }>;
  message?: string;
  changed?: Readonly<{ hidden: boolean; version: number }>;
}>;

/**
 * Reopens the getting-started guide on every device, "Reopen the guide" (IHM-53, CL-IHM-18):
 * it stores the setting `onboardingGuideHidden` as false with `expectedVersion`, the version
 * of the interface settings that Help showed. A save sent with a stale version is refused
 * with the setting as it now stands, for the notice of CL-IHM-18. Home reads the setting at
 * each request, so the guide shows again there. The session is checked first, as in every
 * Server Action.
 */
export async function reopenGuideAction(expectedVersion: number): Promise<ReopenGuideState> {
  await guardScreen(paths.help());
  const database = await getDb();
  if (!database.ok) {
    logger.error('The getting-started guide could not be reopened.', {
      cause: database.error.kind,
    });
    return { message: sentence('interface.helpGuideNotReopenedMessage') };
  }
  const saved = await database.db.transaction(async (tx) =>
    setUiSetting(tx, { key: 'onboardingGuideHidden', value: false, expectedVersion }),
  );
  if (!saved.ok) {
    const { value, version } = saved.error.current;
    return { changed: { hidden: value, version } };
  }
  refresh();
  return { reopened: { version: saved.value.version } };
}
