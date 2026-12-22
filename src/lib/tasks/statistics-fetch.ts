// The pending statistics fetch resumption (module map §4 `statistics-fetch`; STA-36, STA-39,
// STA-40, TRV-30): the handler that drains the due units of the fetch queue between two
// statistics updates, careers, import seasons, refetches and retries alike.
import { processFetchQueue } from '@/lib/games';
import { statsSource } from '@/lib/stats-source';

import { fetchQueueHooks } from './fetch-hooks';

import type { ChunkOutcome, TaskContext } from '@/lib/scheduler';

// The units keep their place by their leases (TRV-30) and nothing reads the scheduler's
// cursor: this one only tells the scheduler that the run goes on.
const CONTINUES = 'queue';
const MORE: ChunkOutcome = { kind: 'more', cursor: CONTINUES };
const SUCCEEDED: ChunkOutcome = { kind: 'done', result: 'succeeded' };
const FAILED: ChunkOutcome = { kind: 'done', result: 'failed' };

/**
 * Runs one chunk of the statistics fetch (module map §4 `statistics-fetch`; STA-36, STA-39,
 * STA-40, TRV-30): drains the due units of the fetch queue in STA-40 order within the
 * pass's budget, with the hooks of `fetchQueueHooks`. A queue left with no due unit ends
 * the run as succeeded; one that the deadline cut answers `more`; a statistics source that
 * is not configured ends the run as failed before any unit is leased, and so does a hook's
 * failure, its unit put back due at once. The outages, quota deferrals and retries are the
 * queue's own, and the number of units settled is not stored: a handler has no way to
 * write a run's summary.
 */
export async function runStatisticsFetch(context: TaskContext): Promise<ChunkOutcome> {
  const access = statsSource();
  if (!access.ok) {
    return FAILED;
  }
  // The port stops a call at the deadline by itself and nothing in a pass stops a run early,
  // so the signal is one that nothing aborts.
  const run = await processFetchQueue(
    {
      db: context.db,
      source: access.source,
      deadline: context.budget.endsAt,
      signal: new AbortController().signal,
      taskRunId: context.runId,
    },
    fetchQueueHooks,
  );
  if (!run.ok) {
    return FAILED;
  }
  return run.value.drained ? SUCCEEDED : MORE;
}
