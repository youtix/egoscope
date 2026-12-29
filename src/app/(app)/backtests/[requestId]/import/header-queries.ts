import 'server-only';

import { get } from '@/lib/backtests';
import { paths } from '@/lib/navigation';
import { getParam } from '@/lib/params';

import type { BacktestRequestStatus } from '@/lib/backtests';
import type { Database } from '@/lib/db';
import type { EpochMs } from '@/lib/time';
import type { Route } from 'next';

/** What the head of the import screen says of its request, and what its paste area needs (IHM-28). */
export type ImportHeader = Readonly<{
  reference: string;
  status: BacktestRequestStatus;
  /** The address of the request. */
  path: Route<`/backtests/${string}`>;
  player: Readonly<{ displayName: string; path: Route<`/players/${string}`> }>;
  /** The `imports.maxPastedTextMegabytes` parameter (CL-IMP-27). */
  maxMegabytes: number;
  /** The `display.timeZone` setting. */
  timeZone: string;
}>;

/**
 * The header of the import screen of `requestId`, read at `at`: the request and its player,
 * each with its address (IHM-28, IHM-17), whatever the state of the request, since a request
 * to do, imported or canceled can receive a result (IMP-01, IMP-08); or null when no request
 * has that identifier, which the page answers as a missing object (CL-IHM-19). Writes nothing
 * (IMP-03).
 */
export async function importHeader(
  db: Database,
  requestId: number,
  at: EpochMs,
): Promise<ImportHeader | null> {
  const request = await get(db, requestId, at);
  if (request === null) {
    return null;
  }
  return {
    reference: request.reference,
    status: request.status,
    path: paths.request(requestId),
    player: {
      displayName: request.player.displayName,
      path: paths.player(request.player.id),
    },
    maxMegabytes: await getParam(db, 'imports.maxPastedTextMegabytes'),
    timeZone: await getParam(db, 'display.timeZone'),
  };
}
