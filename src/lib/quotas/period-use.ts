// The use that the app counted in the current period of each counted limit of a service
// (TRV-03, TRV-04, CL-TRV-12), in the unit of the limit's value, so that a caller can tell
// what the rest of the period still lets through, such as the end of a long statistics
// fetch (STA-41).
import { now } from '@/lib/time';

import { readStates } from './ledger';
import { scaleOf, SERVICES } from './limits';

import type { LimitKey, QuotaService } from './limits';
import type { Database, Transaction } from '@/lib/db';

/** A counted limit and the use counted in its current period, in the unit of its value. */
export type PeriodUse = Readonly<{ key: LimitKey; used: number }>;

/**
 * The use counted now in the current period of each limit of `service`, in the order of
 * its service sheet, in the unit of the limit's value (a megabyte for bytes): what the
 * guard compares with the entered limit (TRV-03, TRV-04, CL-TRV-12, CL-TRV-28).
 */
export async function periodUse(
  db: Database | Transaction,
  service: QuotaService,
): Promise<readonly PeriodUse[]> {
  const states = await readStates(db, SERVICES[service].limits, now());
  return states.map(({ limit, used }) => ({ key: limit.key, used: used / scaleOf(limit.measure) }));
}
