import { getDb } from '@/lib/db';
import { logger } from '@/lib/log';
import { decide, execute } from '@/lib/scheduler';
import { registry } from '@/lib/tasks';
import { recordTick } from '@/lib/wake-plan';

import type { EpochMs } from '@/lib/time';

// The name that the Cloudflare Worker gives itself; Vercel's schedule names itself by its
// user agent (module map §1.6).
const SOURCE_HEADER = 'x-tick-source';
const USER_AGENT = 'user-agent';
const UNNAMED = 'unnamed';

/** The caller of a tick, by the name its request gives: its `x-tick-source`, else its user agent. */
export function callerOf(headers: Headers): string {
  return headers.get(SOURCE_HEADER) ?? headers.get(USER_AGENT) ?? UNNAMED;
}

/**
 * What an accepted tick does after its answer (module map §1.6 steps 3 to 7; TRV-25,
 * TRV-31, ADR 0025): a tick within a minute of the last accepted one stops there; any other
 * is recorded with its caller, then decided from the wake plan without the database, and
 * opens it only for a pass. A tick whose records the cache cannot give goes on as not a
 * duplicate, the decision limiting a failing cache to one pass an hour.
 */
export async function continueTick(caller: string, at: EpochMs): Promise<void> {
  const recorded = await recordTick(caller, at);
  if (recorded.ok && recorded.isDuplicate) {
    return;
  }
  if (!recorded.ok) {
    logger.warn('The tick records are unknown: the tick goes on as not a duplicate.', {
      cache: recorded.error.kind,
    });
    return;
  }
  const tasks = registry();
  const decision = await decide(tasks, at);
  if (decision.kind === 'idle') {
    return;
  }
  const database = await getDb();
  if (!database.ok) {
    logger.error('The tick needs a database pass, but the database is not configured.', {
      reason: decision.reason,
    });
    return;
  }
  await execute(database.db, tasks);
}
