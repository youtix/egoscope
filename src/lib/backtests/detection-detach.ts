// A detected event leaves the backtest requests of a player it no longer belongs to (Lot 2:
// DET-42), beside detection.ts, which writes the link. The link gives a request its
// deadline and its rank, and every read derives both from the events still attached, so
// nothing else is to be updated once it is gone.
import 'server-only';

import { and, eq, inArray } from 'drizzle-orm';

import { backtestRequestEvents, backtestRequests } from '@/lib/db';

import type { Transaction } from '@/lib/db';

/**
 * Takes the event `eventId` out of every request of the player `playerId`, its former one,
 * whatever the status of the request, in the caller's transaction (DET-42, BKT-07): the
 * owner has corrected its player, and no request lists another player's event. No request
 * row is touched, so a request left with no event stays as it is, and nothing is notified,
 * the change following at once from the owner's action (CL-ALE-09). Its links to other
 * players' requests stay, and so do those of other events. The caller holds the row of the
 * former player `for no key update` before it calls.
 */
export async function detachFromRequests(
  tx: Transaction,
  { eventId, playerId }: Readonly<{ eventId: number; playerId: string }>,
): Promise<void> {
  const requestsOfPlayer = tx
    .select({ id: backtestRequests.id })
    .from(backtestRequests)
    .where(eq(backtestRequests.playerId, playerId));
  await tx
    .delete(backtestRequestEvents)
    .where(
      and(
        eq(backtestRequestEvents.playerEventId, eventId),
        inArray(backtestRequestEvents.backtestRequestId, requestsOfPlayer),
      ),
    );
}
