// The database pass (module map §1.6 steps 5 to 7): under the pass lease, the counters
// flushed, the activity recorded, the due tasks run in leased, resumable chunks, the run
// check, then the wake plan rewritten.
import { randomUUID } from 'node:crypto';

import { getParams } from '@/lib/params';
import { recordDatabaseActivity } from '@/lib/quotas';
import { now, toEpochMs } from '@/lib/time';
import { duringPass, writePlan } from '@/lib/wake-plan';

import { notePlanWritten } from './decide';
import { TIME_ZONE_KEY } from './due';
import { flushCounters } from './flush';
import { releaseLease, takeLease } from './lease';
import { PASS_BUDGET_MS, STALE_AFTER_MS } from './limits';
import { computeWakePlan } from './plan';
import { runCheck } from './run-check';
import { interrupt, isRunning, isWaiting, loadStates } from './runs';
import { runTasks } from './work';

import type { LeaseHeld } from './lease';
import type { RunRow } from './runs';
import type { Pass } from './turn';
import type { Registry } from './types';
import type { Database } from '@/lib/db';
import type { EpochMs } from '@/lib/time';

/** What a call of `execute` did: a pass, or nothing while another pass holds the lease. */
export type PassOutcome =
  Readonly<{ ok: true; passId: string }> | Readonly<{ ok: false; error: LeaseHeld }>;

/** Whether a run that runs has had no progress mark, nor start, for twice the function limit. */
const isStale = (run: RunRow & Readonly<{ startedAt: Date }>, at: EpochMs) =>
  at - (run.progressAt ?? run.startedAt).getTime() >= STALE_AFTER_MS;

/**
 * Closes as interrupted each run without a progress mark, or a start, for twice the
 * function limit, except a run that waits in its ready guard (CL-TRV-07).
 */
async function closeStaleRuns(db: Database, registry: Registry, at: EpochMs): Promise<void> {
  const stateOf = await loadStates(db);
  for (const task of registry) {
    const { latest } = stateOf(task.key);
    if (isRunning(latest) && !isWaiting(task, latest) && isStale(latest, at)) {
      await interrupt(db, latest, at);
    }
  }
}

/** The pass itself, under the lease: stale runs, the run check, the due tasks, the run check, the plan. */
async function runPass(pass: Pass, registry: Registry): Promise<void> {
  const { db, id } = pass;
  await closeStaleRuns(db, registry, now());
  await runCheck(db, registry, { at: now(), passId: id });
  await runTasks(pass, registry);
  const caughtUp = await runCheck(db, registry, { at: now(), passId: id });
  if (caughtUp.length > 0) {
    await runTasks(
      pass,
      registry.filter((task) => caughtUp.includes(task.key)),
    );
  }
  const plan = await computeWakePlan(db, registry, now());
  const written = await writePlan(plan);
  if (written.ok) {
    notePlanWritten(plan.computedAt);
  }
}

/**
 * Runs one database pass (module map §1.6 steps 5 to 7; TRV-25 to TRV-31): it takes the
 * single `scheduler_lease` row, which every pass takes, so that no two passes and no two
 * runs of a task overlap, and gives up while another pass holds it; it uses no session
 * lock or setting, so it works through the pooled connection. Under the lease, and as a
 * pass in which `wakeAt` writes nothing: the counters flushed into the journal and
 * `quotas`, the pass's database activity recorded, stale runs closed as interrupted, the
 * run check, the due tasks of `registry` run in its order in chunks within a budget taken
 * from the function limit, each run recorded with its trigger, pass, progress, cursor and
 * result, the run check again, and the wake plan computed and written in full.
 */
export async function execute(db: Database, registry: Registry): Promise<PassOutcome> {
  const startedAt = now();
  const id = randomUUID();
  const lease = await takeLease(db, id, startedAt);
  if (!lease.ok) {
    return lease;
  }
  try {
    await duringPass(async () => {
      await flushCounters(db);
      await recordDatabaseActivity(db);
      const params = await getParams(db);
      const endsAt = toEpochMs(startedAt + PASS_BUDGET_MS);
      const timeZone = params.get(TIME_ZONE_KEY);
      await runPass({ db, id, endsAt, params, timeZone, started: new Set() }, registry);
    });
  } finally {
    await releaseLease(db, id);
  }
  return { ok: true, passId: id };
}
