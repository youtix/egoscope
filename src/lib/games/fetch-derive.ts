// The derivations that a stored answer of the fetch queue calls for, in its unit's
// transaction (module map §2.4, games): the games past their correction window
// consolidated, the missing sheets marked unavailable and the indicators refreshed, with
// the cases they changed (CL-SEN-17). Internal to games, used by fetch-store.ts.
import { getParams } from '@/lib/params';
import { now } from '@/lib/time';

import { consolidate, markUnavailable } from './completeness';
import { refreshIndicators } from './indicators';

import type { FetchQueueContext } from './fetch-lease';
import type { CasesChange } from './types';
import type { Transaction } from '@/lib/db';

/**
 * The derivations that every stored answer calls for, games, lines, a directory or the
 * player file (STA-33, STA-35, STA-46, STA-47, CL-STA-12): the games past the correction
 * window consolidated, the sheets still missing marked unavailable, and every followed
 * player's indicators refreshed, his first NBA game and his stints included; gives the
 * cases they changed, those of consolidation first (CL-SEN-17).
 */
export async function derive(
  tx: Transaction,
  ctx: FetchQueueContext,
): Promise<readonly CasesChange[]> {
  const params = await getParams(tx);
  const context = { now: now(), timeZone: params.get('display.timeZone') };
  const consolidated = await consolidate(tx, context);
  const unavailable = await markUnavailable(tx, context);
  await refreshIndicators(tx, {
    now: context.now,
    firstCoveredSeason: ctx.source.firstCoveredSeason(),
  });
  return [...(consolidated ?? []), ...(unavailable === null ? [] : [unavailable])];
}
