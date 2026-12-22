// The collection that the owner asks for (COL-14, COL-15, CL-COL-20, TRV-28): one requested
// run of `news-collection` through the scheduler, deferred until the current pass ends.
import 'server-only';

import { and, desc, eq, isNotNull, isNull } from 'drizzle-orm';

import { taskRuns } from '@/lib/db';
import { requestRun } from '@/lib/scheduler';

import type { Database } from '@/lib/db';
import type { Registry, RunRequest } from '@/lib/scheduler';

/** Whether the detection chained after the latest collection run still runs in that run's pass (TRV-26). */
async function isDetectingAfterCollection(db: Database): Promise<boolean> {
  const latestCollection = db
    .select({ passId: taskRuns.passId })
    .from(taskRuns)
    .where(and(eq(taskRuns.taskKey, 'news-collection'), isNotNull(taskRuns.startedAt)))
    .orderBy(desc(taskRuns.startedAt))
    .limit(1);
  const [detecting] = await db
    .select({ id: taskRuns.id })
    .from(taskRuns)
    .where(
      and(
        eq(taskRuns.taskKey, 'detection'),
        isNull(taskRuns.result),
        eq(taskRuns.passId, latestCollection),
      ),
    )
    .limit(1);
  return detecting !== undefined;
}

/**
 * Asks for an on-demand collection (COL-14, CL-COL-20): `scheduler.requestRun` records one
 * requested run of `news-collection`, a repeated request changing nothing, and keeps the next
 * scheduled run; the task is refused while the registry `registry`, which the caller passes
 * since `tasks` composes this module, does not hold it. The unit is the pass, the collection
 * with its chained detection, so the request is deferred until the pass ends, which the
 * screen says, while a collection runs and also while the detection of the latest
 * collection's pass runs.
 */
export async function requestOnDemand(db: Database, registry: Registry): Promise<RunRequest> {
  const request = await requestRun(db, registry, 'news-collection');
  return !request.ok || request.deferred
    ? request
    : { ok: true, deferred: await isDetectingAfterCollection(db) };
}
