// The wait of a fetch unit for a quota (STA-39, TRV-06): the instant that ends it, which a
// quota answer of the source and a deferral of the quota guard share, and the settling of a
// deferral. Internal to `games`, used by outage.ts.
import { eq } from 'drizzle-orm';

import { fetchQueueItems } from '@/lib/db';
import { nextAvailableAt } from '@/lib/quotas';
import { now, toEpochMs } from '@/lib/time';

import type { Database } from '@/lib/db';
import type { EpochMs } from '@/lib/time';

/** A unit's wait for a quota: the reset that its answer or its deferral gave, if any, and the retry interval. */
export type QuotaWait = Readonly<{ resumeAt: EpochMs | null; intervalMs: number }>;

/**
 * The instant at which a unit that waits for a quota is due (STA-39, TRV-06): the reset that
 * the answer or the deferral gave when it is later than now; when they gave none, the next
 * period of the quota the owner entered, as the quota guard computes it, when that is later;
 * else the retry interval after now, so that a refusal that no limit explains never makes it
 * due at once.
 */
export async function quotaWaitEnd(db: Database, waiting: QuotaWait): Promise<EpochMs> {
  const resume = waiting.resumeAt ?? (await nextAvailableAt(db, 'statsSource'));
  const at = now();
  return resume !== null && resume > at ? resume : toEpochMs(at + waiting.intervalMs);
}

/**
 * Settles a unit whose call the quota guard deferred (STA-36, STA-37, STA-39): no call was
 * made, so its failures in a row, the reason it waits, the start of its failures and the
 * instant its file's layout changed stay as they are, and a unit that waited after outages
 * still counts toward "Stats source unavailable" from its first failure. Only its next
 * attempt moves, to the end of the wait, and its lease is released. It opens no incident:
 * the guard has opened "quota reached" itself. Gives the instant of the next attempt.
 */
export async function settleDeferral(
  db: Database,
  unitId: number,
  waiting: QuotaWait,
): Promise<EpochMs> {
  const nextAttemptAt = await quotaWaitEnd(db, waiting);
  await db
    .update(fetchQueueItems)
    .set({ nextAttemptAt: new Date(nextAttemptAt), leaseExpiresAt: null })
    .where(eq(fetchQueueItems.id, unitId));
  return nextAttemptAt;
}
