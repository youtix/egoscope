import { checkMissedRuns, execute } from '@/lib/scheduler';

import { registry } from './registry';

import type { Database } from '@/lib/db';
import type { MissedRunsCheck, Registry } from '@/lib/scheduler';
import type { EpochMs } from '@/lib/time';

/**
 * The run check at an opening of the app, which the authenticated layout runs after its
 * answer (module map §2.6, §4; TRV-25, TRV-31, CL-TRV-08): each occurrence of the tasks of
 * `tasks` missed by `at` is journaled once and opens "task not run", and the catch-up pass
 * then starts at once, without waiting for the next tick. While a pass holds the lease it
 * does nothing, since that pass checks at its end.
 */
export async function runCheckAtOpening(
  db: Database,
  at: EpochMs,
  tasks: Registry = registry(),
): Promise<MissedRunsCheck> {
  const check = await checkMissedRuns(db, tasks, at);
  if (check.ok && check.caughtUp.length > tasks.length) {
    await execute(db, tasks);
  }
  return check;
}
