import 'server-only';

import { io } from 'next/cache';

import { inProgress } from '@/lib/backtests';
import { getDb } from '@/lib/db';
import { paths } from '@/lib/navigation';
import { formatRelative, now } from '@/lib/time';
import { formatCount, sentence } from '@/lib/wording';

import { InProgressBannerView } from './in-progress-banner-view';

import type { InProgress } from '@/lib/backtests';
import type { EpochMs } from '@/lib/time';
import type { ReactNode } from 'react';

/** What the banner says of the request in progress: its player, the copy, and the others (IHM-40, CL-IHM-13). */
function messageOf(request: InProgress, at: EpochMs): string {
  const when = formatRelative(request.lastCopiedAt, at);
  const player = request.player.displayName;
  return request.otherCount === 0
    ? sentence('backtests.inProgress', { player, when })
    : sentence('backtests.inProgressWithOthers', {
        player,
        when,
        k: formatCount(request.otherCount),
      });
}

/**
 * The banner "Backtest in progress" that Home shows first (IHM-19, IHM-40, CL-IHM-13): the
 * request to do whose prompt was copied most recently, with how long ago and the number of
 * the other requests in progress, a link to paste its result (IMP-01) and "Later", which
 * hides it on every device until the next copy of any request. Nothing while no request is
 * in progress or the owner hid the banner. Read from the stored copy times, so that every
 * device shows the same, at the time of the request, never in a prerender, and never
 * refreshed on a timer: the age of the copy is written when Home is loaded (module map
 * section 1.8). A server without a database is a deployment fault, which the error screen
 * shows.
 */
export async function InProgressBanner(): Promise<ReactNode> {
  await io();
  const database = await getDb();
  if (!database.ok) {
    throw new Error(`The server cannot read the request in progress: ${database.error.kind}.`);
  }
  const request = await inProgress(database.db);
  if (request === null) {
    return null;
  }
  return (
    <InProgressBannerView
      message={messageOf(request, now())}
      pasteResultHref={paths.importResult(request.id)}
    />
  );
}
