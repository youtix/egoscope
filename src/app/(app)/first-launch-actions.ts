'use server';

import { refresh } from 'next/cache';

import { transaction } from '@/lib/db';
import { logger } from '@/lib/log';
import { guardScreen, paths } from '@/lib/navigation';
import { setUiSetting } from '@/lib/params';
import { sentence } from '@/lib/wording';

/**
 * What the form of "Hide the guide" shows after a refused save: that the app cannot save
 * now, or the guide as it now stands for every device, with the version that a new save
 * carries (CL-IHM-18).
 */
export type HideGuideState = Readonly<{
  message?: string;
  changed?: Readonly<{ hidden: boolean; version: number }>;
}>;

/**
 * Hides the getting-started guide on every device, "Hide the guide" (IHM-53, CL-IHM-18): it
 * stores the setting `onboardingGuideHidden` with `expectedVersion`, the version of the
 * interface settings that the screen showed. A save sent with a stale version is refused
 * with the setting as it now stands, for the notice of CL-IHM-18, and the guide stays: the
 * refusal rolls the transaction back, so it stores nothing. The session is checked first, as
 * in every Server Action.
 */
export async function hideGuideAction(expectedVersion: number): Promise<HideGuideState> {
  await guardScreen(paths.home());
  const saved = await transaction(async (tx) =>
    setUiSetting(tx, { key: 'onboardingGuideHidden', value: true, expectedVersion }),
  );
  if (saved.ok) {
    refresh();
    return {};
  }
  if (saved.error.kind === 'database-not-configured') {
    logger.error('The getting-started guide could not be hidden.', { cause: saved.error.kind });
    return { message: sentence('interface.guideNotHiddenMessage') };
  }
  const { value, version } = saved.error.current;
  return { changed: { hidden: value, version } };
}
