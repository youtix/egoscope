import { record } from '@/lib/journal';

import type { FileResource } from './types';
import type { Transaction } from '@/lib/db';

/**
 * Journals one failed call of the statistics source, in the transaction that settles it
 * (TRV-41, TRV-44): the entry "service call failed" for the service `stats_source`, its
 * technical details holding the service and the `operation`, the file that the unit reads.
 * The source's errors carry no code, address or body, so nothing else is kept. Written
 * for an outage alone, never for a quota answer, an interrupted call or an answer that is
 * data or a state of the source, which are no failed call.
 */
export async function journalFailedCall(tx: Transaction, operation: FileResource): Promise<void> {
  await record(tx, {
    messageKey: 'service_call_failed',
    params: { service: 'stats_source' },
    technicalDetails: { service: 'stats_source', operation },
  });
}
