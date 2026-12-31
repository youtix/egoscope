// The Lot 2 reaction of the requests section of the to-do list (module map 1.10): the
// detected events attached to each request to do.
import 'server-only';

import { attachedEvents } from '@/lib/backtests';

import type { AttachedEvent } from '@/lib/backtests';
import type { Database, Transaction } from '@/lib/db';
import type { EpochMs } from '@/lib/time';

/**
 * The detected events attached to each of the requests `requestIds` at `at`, by request
 * identifier (IHM-20, IHM-65, BKT-07, BKT-18, CL-BKT-23): whatever the trigger of the
 * request, in the order of `attachedEvents`, a dismissed one kept with its mark; an empty
 * list for a request without any. One read of `attachedEvents` per request, one after the
 * other.
 */
export async function attachedEventsOf(
  db: Database | Transaction,
  requestIds: readonly number[],
  at: EpochMs,
): Promise<ReadonlyMap<number, readonly AttachedEvent[]>> {
  const byRequest = new Map<number, readonly AttachedEvent[]>();
  for (const id of requestIds) {
    const attached = await attachedEvents(db, id, at);
    byRequest.set(id, attached.events);
  }
  return byRequest;
}
