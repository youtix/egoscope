// The daily statistics update (module map §4 `statistics-update`; STA-32, STA-42, CL-TRV-23):
// the handler of the scheduled and on-demand runs. Its first chunk plans the update, the next
// ones drain the fetch queue, and the last one ends the run (statistics-update-end.ts); the
// wait for the source before it is the ready guard's (statistics-update-guard.ts).
import { z } from 'zod';

import { eventsOfPlayer } from '@/lib/events';
import { establishedMappings, planDailyUpdate, processFetchQueue } from '@/lib/games';
import { recordUpdateDay } from '@/lib/scheduler';
import { statsSource } from '@/lib/stats-source';
import { toEpochMs } from '@/lib/time';

import { fetchQueueHooks } from './fetch-hooks';
import { endStatisticsUpdate } from './statistics-update-end';
import { competitionDayOfRun, recentRunsOf } from './statistics-update-guard';

import type { Database } from '@/lib/db';
import type { DailyUpdateFinding, DailyUpdateRun, RefreshFinding } from '@/lib/games';
import type { ChunkOutcome, TaskContext } from '@/lib/scheduler';
import type { PlayerId } from '@/lib/stats-engine';
import type { StatsSource } from '@/lib/stats-source';
import type { IsoDate } from '@/lib/time';

const FAILED: ChunkOutcome = { kind: 'done', result: 'failed' };

const FINDINGS = [
  'refresh',
  'no_refresh',
  'no_competition_day',
] as const satisfies readonly RefreshFinding[];

// Where a run resumes once it is planned: the finding of its plan, whole, since a resumed run
// is a new row that holds none of it (TRV-30).
const findingSchema = z.strictObject({
  found: z.enum(FINDINGS),
  lastRefreshAt: z.int().transform(toEpochMs).nullable(),
});

const findingOf = (cursor: string): DailyUpdateFinding => findingSchema.parse(JSON.parse(cursor));

/**
 * The days of each followed player's historical events, whose seasons his history request puts
 * first (IMP-34, STA-40): every one of them, its case pending or not, since a season already
 * stored is never asked again.
 */
async function historicalDays(db: Database): Promise<DailyUpdateRun['pendingCaseDays']> {
  const mappings = await establishedMappings(db);
  const days = new Map<PlayerId, readonly IsoDate[]>();
  for (const playerId of mappings.keys()) {
    const events = await eventsOfPlayer(db, playerId);
    const on = events
      .filter((event) => event.origin === 'historical')
      .map((event) => event.referenceDate.on);
    days.set(playerId, [...new Set(on)]);
  }
  return days;
}

/**
 * The first chunk of a run: plans the update of its competition day and records what it found,
 * then gives its finding as the cursor before any unit is read, so that a run cut while it
 * drains the queue never plans, nor reads the publication, again (TRV-30).
 */
async function plan(context: TaskContext, source: StatsSource): Promise<ChunkOutcome> {
  const { db, runId } = context;
  const competitionDay = await competitionDayOfRun(db, runId);
  const planned = await planDailyUpdate(db, source, {
    at: context.now,
    trigger: context.trigger,
    competitionDay,
    recentRuns: await recentRunsOf(db, { runId, competitionDay }),
    pendingCaseDays: await historicalDays(db),
    passId: context.passId,
  });
  if (!planned.ok) {
    return FAILED;
  }
  await recordUpdateDay(db, runId, {
    competitionDayOn: competitionDay,
    lastRefreshSeenAt: planned.value.lastRefreshAt,
  });
  return { kind: 'more', cursor: JSON.stringify(planned.value) };
}

/**
 * Runs one chunk of the daily statistics update (module map §4 `statistics-update`; STA-32,
 * STA-40, STA-42, CL-SEN-16, CL-TRV-23, CL-TRV-30, TRV-30, TRV-33): the plan first, then the
 * fetch queue within the pass's budget, with the hooks that record the recalculation jobs and
 * the derivation requests of each unit, and, once no unit is due, the final step, which ends
 * the run as succeeded or source late. A statistics source that is not configured, or a
 * refusing hook, whose unit is put back due at once, ends it as failed. The outages, the
 * quota deferrals and their retries are the queue's own: they do not keep the run going.
 */
export async function runStatisticsUpdate(context: TaskContext): Promise<ChunkOutcome> {
  const access = statsSource();
  if (!access.ok) {
    return FAILED;
  }
  if (context.cursor === null) {
    return plan(context, access.source);
  }
  const finding = findingOf(context.cursor);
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
  return run.value.drained
    ? endStatisticsUpdate(context, finding)
    : { kind: 'more', cursor: context.cursor };
}
