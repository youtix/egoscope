'use server';

import { revalidatePath } from 'next/cache';

import { requireSession } from '@/lib/auth';
import { hideInProgressBanner } from '@/lib/backtests';
import { getDb, transaction } from '@/lib/db';
import { logger } from '@/lib/log';
import { paths } from '@/lib/navigation';
import { getParam } from '@/lib/params';
import { formatInstant } from '@/lib/time';
import { sentence } from '@/lib/wording';

import type { UiSetting } from '@/lib/params';

/** An address of the login page. */
type LogInPage = `/log-in?${string}`;

/**
 * What the "Later" form shows after it was sent: nothing when the banner is hidden, which
 * Home then no longer shows; a message when it could not be hidden; the setting as it now
 * stands, written, when it changed meanwhile (CL-IHM-18); or the login page that the
 * device loads again as a new document, to erase its data first, when its session has
 * ended (IHM-08, IHM-40).
 */
export type HideBannerState = Readonly<{
  message?: string;
  currentVersion?: string;
  reloadAt?: LogInPage;
}>;

/** The login page that returns to Home. */
const LOG_IN_TO_HOME: LogInPage = `/log-in?${new URLSearchParams({ next: paths.home() }).toString()}`;

/** The answer while the banner cannot be hidden, whose cause only the server log names (TRV-64). */
function notHidden(cause: string): HideBannerState {
  logger.error('The banner was not hidden.', { cause });
  return { message: sentence('backtests.bannerNotHiddenNow') };
}

/** The setting that "Later" saves, as the notice of a change made elsewhere shows it (CL-IHM-18). */
async function currentVersionOf(
  current: UiSetting<'inProgressBannerHiddenAt'>,
): Promise<HideBannerState> {
  if (current.value === null) {
    return { currentVersion: sentence('backtests.bannerShown') };
  }
  const database = await getDb();
  if (!database.ok) {
    return notHidden(database.error.kind);
  }
  const zone = await getParam(database.db, 'display.timeZone');
  return {
    currentVersion: sentence('backtests.bannerHiddenSince', {
      instant: formatInstant(current.value, zone, 'short'),
    }),
  };
}

/**
 * Hides the "Backtest in progress" banner on every device, the owner's "Later" (IHM-40,
 * CL-IHM-13): the instant is saved over the interface setting, and the banner shows again
 * at the next copy of any request's prompt. Like every Server Action it checks the
 * session first; a device without one is sent to the login page. The save reads the
 * setting's version itself, so the form carries none, and only another save of the
 * interface settings in between refuses it, which shows the notice of CL-IHM-18.
 */
export async function hideInProgressBannerAction(): Promise<HideBannerState> {
  const session = await requireSession(paths.home());
  if (!session.ok) {
    return session.error.kind === 'log-in' || session.error.kind === 'choose-password'
      ? { reloadAt: LOG_IN_TO_HOME }
      : notHidden(session.error.kind);
  }
  const hidden = await transaction(async (tx) => hideInProgressBanner(tx));
  if (hidden.ok) {
    revalidatePath(paths.home());
    return {};
  }
  return hidden.error.kind === 'changed_elsewhere'
    ? currentVersionOf(hidden.error.current)
    : notHidden(hidden.error.kind);
}
