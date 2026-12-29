'use server';

import { refresh } from 'next/cache';
import { redirect } from 'next/navigation';

import { requireSession } from '@/lib/auth';
import { paths } from '@/lib/navigation';
import { checkInstallation } from '@/lib/tasks';
import { sentence } from '@/lib/wording';

import type { InstallationCheck } from '@/lib/tasks';
import type { Route } from 'next';

/** What the section shows after an attempt: the results of the check, or why it was not made. */
export type InstallationCheckAnswer =
  Readonly<{ ok: true; check: InstallationCheck }> | Readonly<{ ok: false; message: string }>;

/**
 * Runs the installation check from the status screen (TRV-47, IHM-70), for an open session
 * only (TRV-58), and answers one result per service; the screen is then read again, since the
 * check rewrites the wake plan whose next wake-up it shows. It takes nothing from the device,
 * and a server that cannot check the session answers a fixed message, which names neither the
 * cause nor a variable (TRV-64). A session is checked in the database, so while the database
 * is down the check cannot be started from this screen.
 */
export async function startInstallationCheck(): Promise<InstallationCheckAnswer> {
  const session = await requireSession(paths.status());
  if (!session.ok) {
    return 'redirect' in session.error
      ? // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- auth writes the target, a login or choose-password address, as a string, as screen-guard.ts reads it, so typed routes cannot check it
        redirect(session.error.redirect as Route)
      : { ok: false, message: sentence('crossCutting.statusCheckUnavailable') };
  }
  const check = await checkInstallation();
  refresh();
  return { ok: true, check };
}
